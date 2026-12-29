package com.turystack.molda.query

import com.turystack.molda.runtime.ApiException
import com.turystack.molda.runtime.HttpRequest
import com.turystack.molda.runtime.MoldaException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import java.io.IOException
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

@Serializable
private data class Note(val text: String)

/** A server the test answers by hand: the next answers in order, else `server-<text>`. */
private class Server {
    val sent = ArrayList<Pair<String, String>>()
    val answers = ArrayDeque<Result<String>>()

    fun send(note: Note, key: String): String {
        sent.add(note.text to key)
        return answers.removeFirstOrNull()?.getOrThrow() ?: "server-${note.text}"
    }

    val keys: List<String> get() = sent.map { it.second }
}

private class Log {
    val sent = ArrayList<String>()
    val failed = ArrayList<String>()
}

private fun network(): Result<String> = Result.failure(MoldaException.Network(IOException("offline")))

private fun status(status: Int): Result<String> = Result.failure(ApiException(status, null, "HTTP $status"))

@OptIn(ExperimentalCoroutinesApi::class)
class OutboxTest {
    private fun TestScope.outbox(
        server: Server,
        store: QueryCacheStore? = null,
        lifecycle: ManualAppLifecycle? = null,
        connectivity: ManualConnectivity? = null,
        maximumAttempts: Int = 5,
        log: Log = Log(),
    ): Outbox<Note, String> =
        Outbox(
            backgroundScope,
            Note.serializer(),
            store = store,
            maximumAttempts = maximumAttempts,
            appLifecycle = lifecycle,
            connectivity = connectivity,
            clock = VirtualClock(this),
            send = { note, key -> server.send(note, key) },
            onSent = { item, output -> log.sent.add("${item.input.text}=$output") },
            onFailed = { item, _ -> log.failed.add(item.input.text) },
        )

    @Test
    fun sendsInOrderWithEachItemsOwnKeyAndLeavesNothing() = runTest {
        val server = Server()
        val log = Log()
        val box = outbox(server, log = log)
        val first = box.enqueue(Note("a"), "k-1")
        box.enqueue(Note("b"), "k-2")
        assertEquals(OutboxItemState.Pending, first.state)
        box.flush()
        assertEquals(listOf("k-1", "k-2"), server.keys)
        assertTrue(box.items.value.isEmpty())
        assertEquals(listOf("a=server-a", "b=server-b"), log.sent)
    }

    @Test
    fun aKeyAlreadyWaitingIsNotAddedTwice() = runTest {
        val server = Server().apply { answers.add(network()) }
        val box = outbox(server)
        box.enqueue(Note("a"), "k-1")
        box.flush()
        assertEquals("a", box.enqueue(Note("changed"), "k-1").input.text)
        assertEquals(1, box.items.value.size)
    }

    @Test
    fun noAnswerKeepsTheItemPendingStopsTheFlushAndTheConnectionComingBackSendsIt() = runTest {
        val server = Server().apply { answers.add(network()) }
        val connectivity = ManualConnectivity()
        val lifecycle = ManualAppLifecycle()
        val box = outbox(server, lifecycle = lifecycle, connectivity = connectivity)
        runCurrent()
        box.enqueue(Note("a"), "k-1")
        box.enqueue(Note("b"), "k-2")
        box.flush()
        assertEquals(listOf("k-1"), server.keys)
        assertEquals(listOf(OutboxItemState.Pending, OutboxItemState.Pending), box.items.value.map { it.state })
        assertEquals(1, box.items.value[0].attempts)
        assertNotNull(box.items.value[0].error)

        connectivity.reconnected()
        runCurrent()
        box.flush()
        assertEquals(listOf("k-1", "k-1", "k-2"), server.keys)
        assertTrue(box.items.value.isEmpty())

        server.answers.add(status(503))
        box.enqueue(Note("c"), "k-3")
        box.flush()
        assertEquals(listOf(OutboxItemState.Pending), box.items.value.map { it.state })
        lifecycle.enteredForeground()
        runCurrent()
        box.flush()
        assertTrue(box.items.value.isEmpty())
    }

    @Test
    fun aRefusalFailsTheItemAndTheFlushGoesOn() = runTest {
        val server = Server().apply {
            answers.add(status(422))
            answers.add(Result.success("ok"))
        }
        val log = Log()
        val box = outbox(server, log = log)
        box.enqueue(Note("a"), "k-1")
        box.enqueue(Note("b"), "k-2")
        box.flush()
        assertEquals(listOf("k-1"), box.items.value.map { it.idempotencyKey })
        assertEquals(OutboxItemState.Failed, box.items.value[0].state)
        assertEquals(422, (box.items.value[0].error as ApiException).status)
        assertEquals(listOf("a"), log.failed)
        assertEquals(listOf("b=ok"), log.sent)

        box.retry("k-1")
        box.flush()
        assertEquals(listOf("k-1", "k-2", "k-1"), server.keys)
        assertTrue(box.items.value.isEmpty())
    }

    @Test
    fun passingFailuresEndInFailedAfterTheMaximumAttempts() = runTest {
        val server = Server().apply { repeat(3) { answers.add(status(500)) } }
        val box = outbox(server, maximumAttempts = 2)
        box.enqueue(Note("a"), "k-1")
        box.flush()
        assertEquals(OutboxItemState.Pending, box.items.value[0].state)
        box.flush()
        assertEquals(OutboxItemState.Failed, box.items.value[0].state)
        assertEquals(2, box.items.value[0].attempts)
        box.flush()
        assertEquals(2, server.sent.size)
    }

    @Test
    fun discardRemovesAnItemThatIsNotBeingSent() = runTest {
        val server = Server().apply { answers.add(status(400)) }
        val box = outbox(server)
        box.enqueue(Note("a"), "k-1")
        box.flush()
        assertTrue(box.discard("k-1"))
        assertFalse(box.discard("k-1"))
        assertTrue(box.items.value.isEmpty())
    }

    @Test
    fun itemsOutliveTheProcessThroughTheStoreAndClearRemovesIt() = runTest {
        val store = MemoryQueryCacheStore()
        val server = Server().apply { answers.add(network()) }
        val first = outbox(server, store = store)
        first.enqueue(Note("a/1"), "k-1")
        first.enqueue(Note("b"), "k-2")
        first.flush()
        runCurrent()
        val file = Json.parseToJsonElement(store.bytes!!.decodeToString()).jsonObject
        assertEquals(JsonPrimitive("molda-outbox"), file["format"])
        assertEquals(JsonObject(mapOf("text" to JsonPrimitive("a/1"))), file["items"]!!.jsonArray[0].jsonObject["input"])
        assertTrue(store.bytes!!.decodeToString().contains("\"a/1\""))

        val secondServer = Server()
        val second = outbox(secondServer, store = store)
        second.enqueue(Note("c"), "k-3")
        assertEquals(2, second.restore())
        second.flush()
        // What was waiting goes first, then what was enqueued since.
        assertEquals(listOf("k-1", "k-2", "k-3"), secondServer.keys)
        assertTrue(second.items.value.isEmpty())
        runCurrent()
        assertNull(store.bytes)

        second.enqueue(Note("d"), "k-4")
        second.clear()
        runCurrent()
        assertTrue(second.items.value.isEmpty())
        assertNull(store.bytes)
    }

    @Test
    fun aFileOfAnotherFormatIsIgnored() = runTest {
        val store = MemoryQueryCacheStore("""{"format":"other","version":1,"items":[]}""".encodeToByteArray())
        assertEquals(0, outbox(Server(), store = store).restore())
    }

    @Test
    fun aNewIdempotencyKeyIsALowercaseUuidEachTime() {
        val first = HttpRequest.newIdempotencyKey()
        assertEquals(first, UUID.fromString(first).toString())
        assertEquals(first, first.lowercase())
        assertNotEquals(first, HttpRequest.newIdempotencyKey())
        assertEquals("idempotency-key", HttpRequest.IDEMPOTENCY_KEY_HEADER)
    }
}
