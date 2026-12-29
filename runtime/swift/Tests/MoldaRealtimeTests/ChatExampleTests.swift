import Foundation
@testable import MoldaQuery
@testable import MoldaRealtime
import MoldaRuntime
import Testing

// The README's chat example ("Realtime chat"), run against a scripted server: the pieces composed as
// an app composes them.

private struct Message: Codable, Hashable, Sendable {
    var messageId: String
    var clientMessageId: String?
    var text: String
}

private struct MessagePage: Codable, Hashable, Sendable {
    var data: [Message]
    var nextCursor: String?
}

private struct SendMessageBody: Codable, Hashable, Sendable {
    var conversationId: String
    var clientMessageId: String
    var text: String
}

/// The API as the chat sees it: the list, one message, and the send with its idempotency key.
@MainActor
private final class ChatServer {
    var stored: [Message] = []
    var isOnline = true
    var sendKeys: [String] = []

    func listMessages(cursor: String?) -> MessagePage {
        MessagePage(data: stored, nextCursor: nil)
    }

    func getMessage(_ id: String) throws -> Message {
        guard let message = stored.first(where: { $0.messageId == id }) else { throw MoldaError.api(ApiError(status: 404, message: "HTTP 404")) }
        return message
    }

    func sendMessage(_ body: SendMessageBody, idempotencyKey: String) throws -> Message {
        sendKeys.append(idempotencyKey)
        guard isOnline else { throw MoldaError.network(URLError(.notConnectedToInternet)) }
        // The server applies a key once: a second send of it answers the same message.
        if let existing = stored.first(where: { $0.clientMessageId == body.clientMessageId }) { return existing }
        let message = Message(messageId: "m-\(stored.count + 1)", clientMessageId: body.clientMessageId, text: body.text)
        stored.insert(message, at: 0)
        return message
    }
}

@MainActor
struct ChatExampleTests {
    @Test func aMessageSentOfflineIsShownAtOnceSentOnReconnectionAndNeverShownTwice() async throws {
        let clock = TestClock()
        let server = ChatServer()
        server.stored = [Message(messageId: "m-1", clientMessageId: nil, text: "hello")]
        let queryClient = QueryClient(appLifecycle: nil, connectivity: nil, now: { clock.now }, sleep: { try await clock.sleep($0) })
        let transport = ManualRealtimeTransport()
        let realtime = RealtimeClient(
            configuration: RealtimeConfiguration(httpEndpoint: URL(string: "https://abc.appsync-api.us-east-1.amazonaws.com/event")!)!,
            authorization: .apiKey("da2-test"),
            transport: transport,
            queryClient: queryClient,
            appLifecycle: nil,
            connectivity: nil,
            sleep: { try await clock.sleep($0) },
            random: { 0 }
        )

        // The conversation screen.
        let request = InfiniteQueryRequest<MessagePage, Message>(
            key: QueryKey(["message", "listMessages", "infinite"], ["conversation_id": "c-1"]),
            fetch: { cursor in server.listMessages(cursor: cursor) },
            nextCursor: { $0.nextCursor },
            items: { $0.data }
        )
        let list = queryClient.infiniteQuery(request)
        let observing = Task { await list.observe() }
        let messages = OptimisticItems<MessagePage, Message>(
            client: queryClient,
            key: request.key,
            items: { $0.data },
            replacingItems: { page, items in var page = page; page.data = items; return page },
            id: { $0.messageId },
            clientId: { $0.clientMessageId }
        )
        let outbox = Outbox<SendMessageBody, Message>(
            store: MemoryQueryCacheStore(),
            appLifecycle: nil,
            connectivity: realtime,
            send: { body, key in try server.sendMessage(body, idempotencyKey: key) },
            onSent: { item, sent in messages.confirm(clientId: item.idempotencyKey, with: sent) },
            onFailed: { item, _ in messages.fail(clientId: item.idempotencyKey) }
        )
        let room = realtime.subscribe("/chat/conversation/c-1")
        let created = realtime.on("message.created") { event in
            guard event.channel == room.channel, let messageId = event.payload.objectValue?["message_id"]?.stringValue else { return }
            if let message = try? server.getMessage(messageId) { messages.upsert(message) }
        }
        realtime.connect()
        await settle()
        transport.connections.last!.acknowledge()
        await settle()
        #expect(list.state.items.map(\.text) == ["hello"])

        // Offline: the message shows at once, `sending`, and waits in the outbox.
        server.isOnline = false
        let key = HTTPRequest.newIdempotencyKey()
        messages.insert(Message(messageId: key, clientMessageId: key, text: "on my way"))
        outbox.enqueue(SendMessageBody(conversationId: "c-1", clientMessageId: key, text: "on my way"), idempotencyKey: key)
        await outbox.flush()
        #expect(list.state.items.map(\.text) == ["on my way", "hello"])
        #expect(messages.statuses[key] == .sending)
        #expect(outbox.items.map(\.state) == [.pending])

        // The connection drops and comes back: the list refetches (the gap), the unsent message stays
        // first, and the outbox sends it with the same key.
        server.isOnline = true
        transport.connections.last!.drop()
        await settle()
        await clock.advance(by: .milliseconds(500))
        transport.connections.last!.acknowledge()
        await settle()
        await outbox.flush()
        await settle()
        #expect(server.sendKeys == [key, key])
        #expect(outbox.items.isEmpty)
        #expect(messages.statuses.isEmpty)
        #expect(list.state.items.map(\.messageId) == ["m-2", "m-1"])

        // The server's event for the same message changes nothing: it is never shown twice.
        let subscribe = try #require(transport.connections.last!.sent.last { $0.contains(#""subscribe""#) })
        let id = try #require(RealtimeMessages.Incoming(subscribe)?.id)
        transport.connections.last!.deliver(#"{"type":"data","id":"\#(id)","event":["{\"type\":\"message.created\",\"message_id\":\"m-2\"}"]}"#)
        await settle()
        #expect(list.state.items.map(\.messageId) == ["m-2", "m-1"])

        // Leaving the screen.
        room.unsubscribe()
        created.cancel()
        messages.close()
        observing.cancel()
    }
}
