package com.turystack.molda.realtime

import com.turystack.molda.query.InfiniteQueryRequest
import com.turystack.molda.query.MemoryQueryCacheStore
import com.turystack.molda.query.OptimisticItems
import com.turystack.molda.query.OptimisticStatus
import com.turystack.molda.query.Outbox
import com.turystack.molda.query.OutboxItemState
import com.turystack.molda.query.QueryClient
import com.turystack.molda.query.QueryKey
import com.turystack.molda.runtime.ApiException
import com.turystack.molda.runtime.HttpRequest
import com.turystack.molda.runtime.MoldaException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.io.IOException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.milliseconds

// The README's chat example ("Realtime chat"), run against a scripted server: the pieces composed as an app composes
// them. The same story as Swift's ChatExampleTests.

private data class ChatMessage(val messageId: String, val clientMessageId: String?, val text: String)

private data class ChatPage(val data: List<ChatMessage>, val nextCursor: String?)

@Serializable
private data class SendMessageBody(val conversationId: String, val clientMessageId: String, val text: String)

private class ChatServer {
    val stored = ArrayList<ChatMessage>()
    var isOnline = true
    val sendKeys = ArrayList<String>()

    fun listMessages(): ChatPage = ChatPage(stored.toList(), null)

    fun getMessage(id: String): ChatMessage = stored.firstOrNull { it.messageId == id } ?: throw ApiException(404, null, "HTTP 404")

    fun sendMessage(body: SendMessageBody, idempotencyKey: String): ChatMessage {
        sendKeys.add(idempotencyKey)
        if (!isOnline) throw MoldaException.Network(IOException("offline"))
        // The server applies a key once: a second send of it answers the same message.
        stored.firstOrNull { it.clientMessageId == body.clientMessageId }?.let { return it }
        return ChatMessage("m-${stored.size + 1}", body.clientMessageId, body.text).also { stored.add(0, it) }
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class ChatExampleTest {
    @Test
    fun aMessageSentOfflineIsShownAtOnceSentOnReconnectionAndNeverShownTwice() = runTest {
        val server = ChatServer().apply { stored.add(ChatMessage("m-1", null, "hello")) }
        val queryClient = QueryClient(backgroundScope)
        val transport = ManualRealtimeTransport()
        val realtime = RealtimeClient(
            backgroundScope,
            RealtimeConfiguration.fromHttpEndpoint("https://abc.appsync-api.us-east-1.amazonaws.com/event")!!,
            RealtimeAuthorization.apiKey("da2-test"),
            transport,
            queryClient = queryClient,
            random = { 0.0 },
        )

        // The conversation screen.
        val request = InfiniteQueryRequest<ChatPage, ChatMessage>(
            QueryKey(listOf("message", "listMessages", "infinite"), mapOf("conversation_id" to "c-1")),
            { server.listMessages() },
            { it.nextCursor },
            { it.data },
        )
        val list = queryClient.infiniteQuery(request)
        backgroundScope.launch { list.state.collect { } }
        val messages = OptimisticItems<ChatPage, ChatMessage>(
            queryClient,
            request.key,
            items = { it.data },
            replacingItems = { page, items -> page.copy(data = items) },
            id = { it.messageId },
            clientId = { it.clientMessageId },
        )
        val outbox = Outbox<SendMessageBody, ChatMessage>(
            backgroundScope,
            SendMessageBody.serializer(),
            store = MemoryQueryCacheStore(),
            connectivity = realtime,
            send = { body, key -> server.sendMessage(body, key) },
            onSent = { item, sent -> messages.confirm(item.idempotencyKey, sent) },
            onFailed = { item, _ -> messages.fail(item.idempotencyKey) },
        )
        val room = realtime.subscribe("/chat/conversation/c-1")
        val created = realtime.on("message.created") { event ->
            val messageId = ((event.payload as? JsonObject)?.get("message_id") as? JsonPrimitive)?.content
            if (event.channel == room.channel && messageId != null) {
                runCatching { server.getMessage(messageId) }.onSuccess(messages::upsert)
            }
        }
        realtime.connect()
        runCurrent()
        transport.connections.last().acknowledge()
        runCurrent()
        assertEquals(listOf("hello"), list.current.items.map { it.text })

        // Offline: the message shows at once, Sending, and waits in the outbox.
        server.isOnline = false
        val key = HttpRequest.newIdempotencyKey()
        messages.insert(ChatMessage(key, key, "on my way"))
        outbox.enqueue(SendMessageBody("c-1", key, "on my way"), key)
        outbox.flush()
        assertEquals(listOf("on my way", "hello"), list.current.items.map { it.text })
        assertEquals(OptimisticStatus.Sending, messages.statuses.value[key])
        assertEquals(listOf(OutboxItemState.Pending), outbox.items.value.map { it.state })

        // The connection drops and comes back: the list refetches, the unsent message stays first, and the outbox
        // sends it with the same key.
        server.isOnline = true
        transport.connections.last().drop()
        runCurrent()
        advanceTimeBy(500.milliseconds)
        runCurrent()
        transport.connections.last().acknowledge()
        runCurrent()
        outbox.flush()
        runCurrent()
        assertEquals(listOf(key, key), server.sendKeys)
        assertTrue(outbox.items.value.isEmpty())
        assertTrue(messages.statuses.value.isEmpty())
        assertEquals(listOf("m-2", "m-1"), list.current.items.map { it.messageId })

        // The server's event for the same message changes nothing: it is never shown twice.
        val subscribe = transport.connections.last().sent.last { it.contains("\"subscribe\"") }
        val id = RealtimeMessages.Incoming.parse(subscribe)!!.id
        transport.connections.last().deliver("""{"type":"data","id":"$id","event":["{\"type\":\"message.created\",\"message_id\":\"m-2\"}"]}""")
        runCurrent()
        assertEquals(listOf("m-2", "m-1"), list.current.items.map { it.messageId })

        // Leaving the screen.
        room.unsubscribe()
        created.cancel()
        messages.close()
    }
}
