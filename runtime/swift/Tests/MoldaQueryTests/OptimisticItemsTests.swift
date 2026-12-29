import Foundation
import Testing
@testable import MoldaQuery
import MoldaRuntime

private struct Message: Hashable, Sendable {
    var messageId: String
    var clientMessageId: String?
    var text: String
}

private struct MessagePage: Hashable, Sendable {
    var data: [Message]
    var nextCursor: String?
}

/// A newest-first chat list of two pages, answered by `server` on each fetch.
@MainActor
private final class Chat {
    let clock = TestClock()
    let client: QueryClient
    var server: [[Message]]
    let request: InfiniteQueryRequest<MessagePage, Message>
    let list: InfiniteQuery<MessagePage, Message>
    let messages: OptimisticItems<MessagePage, Message>
    private var observing: Task<Void, Never>?

    init(server: [[Message]]) {
        let clock = clock
        client = QueryClient.testing(clock: clock)
        self.server = server
        var request: InfiniteQueryRequest<MessagePage, Message>!
        let pages = ServerPages()
        request = InfiniteQueryRequest(
            key: QueryKey(["message", "listMessages", "infinite"], ["conversation_id": "c-1"]),
            fetch: { cursor in pages.page(cursor) },
            nextCursor: { $0.nextCursor },
            items: { $0.data }
        )
        self.request = request
        list = client.infiniteQuery(request)
        messages = OptimisticItems(
            client: client,
            key: request.key,
            items: { $0.data },
            replacingItems: { page, items in MessagePage(data: items, nextCursor: page.nextCursor) },
            id: { $0.messageId },
            clientId: { $0.clientMessageId }
        )
        pages.chat = self
    }

    func start() async {
        observing = Task { await list.observe() }
        await settle()
        await list.fetchNextPage()
    }

    var ids: [String] { list.state.items.map(\.messageId) }

    func stop() { observing?.cancel() }
}

@MainActor
private final class ServerPages {
    weak var chat: Chat?

    func page(_ cursor: String?) -> MessagePage {
        let pages = chat?.server ?? []
        let index = cursor.flatMap(Int.init) ?? 0
        return MessagePage(data: pages[index], nextCursor: index + 1 < pages.count ? String(index + 1) : nil)
    }
}

private func message(_ id: String, client clientId: String? = nil) -> Message {
    Message(messageId: id, clientMessageId: clientId, text: id)
}

@MainActor
@Suite("OptimisticItems")
struct OptimisticItemsTests {
    @Test func anInsertedItemGoesFirstAndIsReplacedByTheServersOnSuccess() async {
        let chat = Chat(server: [[message("m-3"), message("m-2")], [message("m-1")]])
        await chat.start()
        #expect(chat.ids == ["m-3", "m-2", "m-1"])

        let optimistic = message("tmp-1", client: "tmp-1")
        chat.messages.insert(optimistic)
        #expect(chat.ids == ["tmp-1", "m-3", "m-2", "m-1"])
        #expect(chat.messages.status(of: optimistic) == .sending)

        chat.messages.confirm(clientId: "tmp-1", with: message("m-4", client: "tmp-1"))
        #expect(chat.ids == ["m-4", "m-3", "m-2", "m-1"])
        #expect(chat.messages.statuses.isEmpty)
        #expect(chat.messages.status(of: message("m-4")) == nil)
        chat.stop()
    }

    @Test func aFailedSendStaysMarkedAndARetryMarksItSendingAgain() async {
        let chat = Chat(server: [[message("m-1")]])
        await chat.start()
        chat.messages.insert(message("tmp-1"))
        chat.messages.insert(message("tmp-2"))
        chat.messages.fail(clientId: "tmp-1")
        #expect(chat.messages.statuses == ["tmp-1": .failed, "tmp-2": .sending])
        #expect(chat.ids == ["tmp-2", "tmp-1", "m-1"])

        chat.messages.markSending(clientId: "tmp-1")
        #expect(chat.messages.statuses["tmp-1"] == .sending)
        chat.messages.remove(clientId: "tmp-1")
        #expect(chat.ids == ["tmp-2", "m-1"])
        #expect(chat.messages.statuses == ["tmp-2": .sending])
        chat.stop()
    }

    @Test func aRefetchKeepsEveryUnsentItemFirst() async {
        let chat = Chat(server: [[message("m-1")]])
        await chat.start()
        chat.messages.insert(message("tmp-1"))
        chat.messages.insert(message("tmp-2"))
        chat.messages.fail(clientId: "tmp-1")
        chat.server = [[message("m-2"), message("m-1")]]
        chat.client.invalidate(QueryKey("message"))
        await settle()
        #expect(chat.ids == ["tmp-2", "tmp-1", "m-2", "m-1"])

        // Once the server has it, the refetch shows its own and the optimistic one is not added.
        chat.messages.confirm(clientId: "tmp-2", with: message("m-3", client: "tmp-2"))
        chat.server = [[message("m-3"), message("m-2"), message("m-1")]]
        chat.client.invalidate(QueryKey("message"))
        await settle()
        #expect(chat.ids == ["tmp-1", "m-3", "m-2", "m-1"])

        chat.messages.close()
        chat.client.invalidate(QueryKey("message"))
        await settle()
        #expect(chat.ids == ["m-3", "m-2", "m-1"])
        chat.stop()
    }

    @Test func aPushedItemReplacesItsOptimisticOneAndIsNeverShownTwice() async {
        let chat = Chat(server: [[message("m-1")]])
        await chat.start()
        chat.messages.insert(message("tmp-1", client: "tmp-1"))
        // The realtime event brought the server's item, carrying the client id.
        chat.messages.upsert(message("m-2", client: "tmp-1"))
        #expect(chat.ids == ["m-2", "m-1"])
        #expect(chat.messages.statuses.isEmpty)
        // The send's answer comes after: nothing more.
        chat.messages.confirm(clientId: "tmp-1", with: message("m-2", client: "tmp-1"))
        #expect(chat.ids == ["m-2", "m-1"])

        // Someone else's message, then an edit of it.
        chat.messages.upsert(message("m-3"))
        chat.messages.upsert(Message(messageId: "m-3", clientMessageId: nil, text: "edited"))
        #expect(chat.ids == ["m-3", "m-2", "m-1"])
        #expect(chat.list.state.items.first?.text == "edited")
        chat.stop()
    }

    @Test func aServerItemThatArrivedFirstWithoutTheClientIdRemovesTheOptimisticOneOnConfirm() async {
        let chat = Chat(server: [[message("m-1")]])
        await chat.start()
        chat.messages.insert(message("tmp-1"))
        chat.messages.upsert(message("m-2"))
        #expect(chat.ids == ["m-2", "tmp-1", "m-1"])
        chat.messages.confirm(clientId: "tmp-1", with: message("m-2"))
        #expect(chat.ids == ["m-2", "m-1"])
        chat.stop()
    }

    @Test func anItemInsertedBeforeAnyPageIsShownWhenTheFirstPageArrives() async {
        let chat = Chat(server: [[message("m-1")]])
        chat.messages.insert(message("tmp-1"))
        #expect(chat.ids.isEmpty)
        await chat.start()
        #expect(chat.ids == ["tmp-1", "m-1"])
        chat.stop()
    }
}
