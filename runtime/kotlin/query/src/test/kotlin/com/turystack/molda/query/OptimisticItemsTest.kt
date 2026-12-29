package com.turystack.molda.query

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

private data class Message(val messageId: String, val clientMessageId: String? = null, val text: String = messageId)

private data class MessagePage(val data: List<Message>, val nextCursor: String?)

/** A newest-first chat list answered by [server] on each fetch, one list per page. */
@OptIn(ExperimentalCoroutinesApi::class)
private class Chat(scope: TestScope, var server: List<List<Message>>) {
    val client = QueryClient(scope.backgroundScope, clock = VirtualClock(scope))
    val request = InfiniteQueryRequest<MessagePage, Message>(
        QueryKey(listOf("message", "listMessages", "infinite"), mapOf("conversation_id" to "c-1")),
        { cursor ->
            val index = cursor?.toInt() ?: 0
            MessagePage(server[index], if (index + 1 < server.size) "${index + 1}" else null)
        },
        { it.nextCursor },
        { it.data },
    )
    val list = client.infiniteQuery(request)
    val messages = OptimisticItems<MessagePage, Message>(
        client,
        request.key,
        items = { it.data },
        replacingItems = { page, items -> page.copy(data = items) },
        id = { it.messageId },
        clientId = { it.clientMessageId },
    )

    suspend fun TestScope.start() {
        backgroundScope.launch { list.state.collect { } }
        runCurrent()
        list.fetchNextPage()
        runCurrent()
    }

    val ids: List<String> get() = list.current.items.map { it.messageId }
}

@OptIn(ExperimentalCoroutinesApi::class)
class OptimisticItemsTest {
    private suspend fun TestScope.chat(server: List<List<Message>>, start: Boolean = true): Chat =
        Chat(this, server).also { if (start) with(it) { start() } }

    @Test
    fun anInsertedItemGoesFirstAndIsReplacedByTheServersOnSuccess() = runTest {
        val chat = chat(listOf(listOf(Message("m-3"), Message("m-2")), listOf(Message("m-1"))))
        assertEquals(listOf("m-3", "m-2", "m-1"), chat.ids)

        val optimistic = Message("tmp-1", "tmp-1")
        chat.messages.insert(optimistic)
        assertEquals(listOf("tmp-1", "m-3", "m-2", "m-1"), chat.ids)
        assertEquals(OptimisticStatus.Sending, chat.messages.statusOf(optimistic))

        chat.messages.confirm("tmp-1", Message("m-4", "tmp-1"))
        assertEquals(listOf("m-4", "m-3", "m-2", "m-1"), chat.ids)
        assertTrue(chat.messages.statuses.value.isEmpty())
        assertNull(chat.messages.statusOf(Message("m-4")))
    }

    @Test
    fun aFailedSendStaysMarkedAndARetryMarksItSendingAgain() = runTest {
        val chat = chat(listOf(listOf(Message("m-1"))))
        chat.messages.insert(Message("tmp-1"))
        chat.messages.insert(Message("tmp-2"))
        chat.messages.fail("tmp-1")
        assertEquals(mapOf("tmp-1" to OptimisticStatus.Failed, "tmp-2" to OptimisticStatus.Sending), chat.messages.statuses.value)
        assertEquals(listOf("tmp-2", "tmp-1", "m-1"), chat.ids)

        chat.messages.markSending("tmp-1")
        assertEquals(OptimisticStatus.Sending, chat.messages.statuses.value["tmp-1"])
        chat.messages.remove("tmp-1")
        assertEquals(listOf("tmp-2", "m-1"), chat.ids)
        assertEquals(mapOf("tmp-2" to OptimisticStatus.Sending), chat.messages.statuses.value)
    }

    @Test
    fun aRefetchKeepsEveryUnsentItemFirst() = runTest {
        val chat = chat(listOf(listOf(Message("m-1"))))
        chat.messages.insert(Message("tmp-1"))
        chat.messages.insert(Message("tmp-2"))
        chat.messages.fail("tmp-1")
        chat.server = listOf(listOf(Message("m-2"), Message("m-1")))
        chat.client.invalidate(QueryKey("message"))
        runCurrent()
        assertEquals(listOf("tmp-2", "tmp-1", "m-2", "m-1"), chat.ids)

        chat.messages.confirm("tmp-2", Message("m-3", "tmp-2"))
        chat.server = listOf(listOf(Message("m-3"), Message("m-2"), Message("m-1")))
        chat.client.invalidate(QueryKey("message"))
        runCurrent()
        assertEquals(listOf("tmp-1", "m-3", "m-2", "m-1"), chat.ids)

        chat.messages.close()
        chat.client.invalidate(QueryKey("message"))
        runCurrent()
        assertEquals(listOf("m-3", "m-2", "m-1"), chat.ids)
    }

    @Test
    fun aPushedItemReplacesItsOptimisticOneAndIsNeverShownTwice() = runTest {
        val chat = chat(listOf(listOf(Message("m-1"))))
        chat.messages.insert(Message("tmp-1", "tmp-1"))
        chat.messages.upsert(Message("m-2", "tmp-1"))
        assertEquals(listOf("m-2", "m-1"), chat.ids)
        assertTrue(chat.messages.statuses.value.isEmpty())
        chat.messages.confirm("tmp-1", Message("m-2", "tmp-1"))
        assertEquals(listOf("m-2", "m-1"), chat.ids)

        chat.messages.upsert(Message("m-3"))
        chat.messages.upsert(Message("m-3", text = "edited"))
        assertEquals(listOf("m-3", "m-2", "m-1"), chat.ids)
        assertEquals("edited", chat.list.current.items.first().text)
    }

    @Test
    fun aServerItemThatArrivedFirstWithoutTheClientIdRemovesTheOptimisticOneOnConfirm() = runTest {
        val chat = chat(listOf(listOf(Message("m-1"))))
        chat.messages.insert(Message("tmp-1"))
        chat.messages.upsert(Message("m-2"))
        assertEquals(listOf("m-2", "tmp-1", "m-1"), chat.ids)
        chat.messages.confirm("tmp-1", Message("m-2"))
        assertEquals(listOf("m-2", "m-1"), chat.ids)
    }

    @Test
    fun anItemInsertedBeforeAnyPageIsShownWhenTheFirstPageArrives() = runTest {
        val chat = chat(listOf(listOf(Message("m-1"))), start = false)
        chat.messages.insert(Message("tmp-1"))
        assertTrue(chat.ids.isEmpty())
        with(chat) { start() }
        assertEquals(listOf("tmp-1", "m-1"), chat.ids)
    }
}
