import Foundation
import Testing
@testable import MoldaQuery
import MoldaRuntime

private struct Note: Codable, Hashable, Sendable {
    var text: String
}

/// A server the test answers by hand: each send waits until the test settles it.
@MainActor
private final class Server {
    private(set) var sent: [(text: String, key: String)] = []
    var answers: [Result<String, MoldaError>] = []

    func send(_ note: Note, _ key: String) async throws -> String {
        sent.append((note.text, key))
        guard !answers.isEmpty else { return "server-\(note.text)" }
        return try answers.removeFirst().get()
    }
}

private func apiError(_ status: Int) -> MoldaError {
    .api(ApiError(status: status, code: nil, message: "HTTP \(status)", fieldErrors: [], metadata: [:], retryAfter: nil))
}

@MainActor
private func outbox(
    _ server: Server,
    store: (any QueryCacheStore)? = nil,
    lifecycle: ManualAppLifecycle? = nil,
    connectivity: ManualConnectivity? = nil,
    maximumAttempts: Int = 5,
    sentLog: SentLog = SentLog()
) -> Outbox<Note, String> {
    Outbox(
        store: store,
        maximumAttempts: maximumAttempts,
        appLifecycle: lifecycle,
        connectivity: connectivity,
        now: { Date(timeIntervalSince1970: 1_795_348_800) },
        send: { note, key in try await server.send(note, key) },
        onSent: { item, output in sentLog.sent.append("\(item.input.text)=\(output)") },
        onFailed: { item, _ in sentLog.failed.append(item.input.text) }
    )
}

@MainActor
private final class SentLog {
    var sent: [String] = []
    var failed: [String] = []
}

@MainActor
@Suite("Outbox")
struct OutboxTests {
    @Test func sendsInOrderWithEachItemsOwnKeyAndLeavesNothing() async {
        let server = Server()
        let log = SentLog()
        let box = outbox(server, sentLog: log)
        let first = box.enqueue(Note(text: "a"), idempotencyKey: "k-1")
        box.enqueue(Note(text: "b"), idempotencyKey: "k-2")
        #expect(first.state == .pending)
        await box.flush()
        #expect(server.sent.map(\.key) == ["k-1", "k-2"])
        #expect(server.sent.map(\.text) == ["a", "b"])
        #expect(box.items.isEmpty)
        #expect(log.sent == ["a=server-a", "b=server-b"])
    }

    @Test func aKeyAlreadyWaitingIsNotAddedTwice() async {
        let server = Server()
        server.answers = [.failure(.network(URLError(.notConnectedToInternet)))]
        let box = outbox(server)
        box.enqueue(Note(text: "a"), idempotencyKey: "k-1")
        await box.flush()
        let again = box.enqueue(Note(text: "changed"), idempotencyKey: "k-1")
        #expect(again.input.text == "a")
        #expect(box.items.count == 1)
    }

    @Test func noAnswerKeepsTheItemPendingStopsTheFlushAndTheConnectionComingBackSendsIt() async {
        let server = Server()
        let connectivity = ManualConnectivity()
        let lifecycle = ManualAppLifecycle()
        server.answers = [.failure(.network(URLError(.notConnectedToInternet)))]
        let box = outbox(server, lifecycle: lifecycle, connectivity: connectivity)
        box.enqueue(Note(text: "a"), idempotencyKey: "k-1")
        box.enqueue(Note(text: "b"), idempotencyKey: "k-2")
        await box.flush()
        #expect(server.sent.map(\.key) == ["k-1"])
        #expect(box.items.map(\.state) == [.pending, .pending])
        #expect(box.items[0].attempts == 1)
        #expect(box.items[0].error != nil)

        connectivity.reconnected()
        await settle()
        await box.flush()
        #expect(server.sent.map(\.key) == ["k-1", "k-1", "k-2"])
        #expect(box.items.isEmpty)

        server.answers = [.failure(apiError(503))]
        box.enqueue(Note(text: "c"), idempotencyKey: "k-3")
        await box.flush()
        #expect(box.items.map(\.state) == [.pending])
        lifecycle.enteredForeground()
        await settle()
        await box.flush()
        #expect(box.items.isEmpty)
    }

    @Test func aRefusalFailsTheItemAndTheFlushGoesOn() async {
        let server = Server()
        let log = SentLog()
        server.answers = [.failure(apiError(422)), .success("ok")]
        let box = outbox(server, sentLog: log)
        box.enqueue(Note(text: "a"), idempotencyKey: "k-1")
        box.enqueue(Note(text: "b"), idempotencyKey: "k-2")
        await box.flush()
        #expect(box.items.map(\.idempotencyKey) == ["k-1"])
        #expect(box.items[0].state == .failed)
        #expect(box.items[0].error?.apiError?.status == 422)
        #expect(log.failed == ["a"])
        #expect(log.sent == ["b=ok"])

        // Retried by hand: sent again with the same key.
        box.retry("k-1")
        await box.flush()
        #expect(server.sent.map(\.key) == ["k-1", "k-2", "k-1"])
        #expect(box.items.isEmpty)
    }

    @Test func passingFailuresEndInFailedAfterTheMaximumAttempts() async {
        let server = Server()
        server.answers = Array(repeating: .failure(apiError(500)), count: 3)
        let box = outbox(server, maximumAttempts: 2)
        box.enqueue(Note(text: "a"), idempotencyKey: "k-1")
        await box.flush()
        #expect(box.items[0].state == .pending)
        await box.flush()
        #expect(box.items[0].state == .failed)
        #expect(box.items[0].attempts == 2)
        await box.flush()
        #expect(server.sent.count == 2)
    }

    @Test func discardRemovesAnItemThatIsNotBeingSent() async {
        let server = Server()
        server.answers = [.failure(apiError(400))]
        let box = outbox(server)
        box.enqueue(Note(text: "a"), idempotencyKey: "k-1")
        await box.flush()
        #expect(box.discard("k-1"))
        #expect(!box.discard("k-1"))
        #expect(box.items.isEmpty)
    }

    @Test func itemsOutliveTheProcessThroughTheStoreAndClearRemovesIt() async throws {
        let store = MemoryQueryCacheStore()
        let server = Server()
        server.answers = [.failure(.network(URLError(.timedOut))), .failure(apiError(409))]
        let first = outbox(server, store: store)
        first.enqueue(Note(text: "a/1"), idempotencyKey: "k-1")
        first.enqueue(Note(text: "b"), idempotencyKey: "k-2")
        await first.flush()
        await settle()
        let written = try #require(await store.data)
        let file = try JSONDecoder().decode(JSONValue.self, from: written)
        #expect(file.objectValue?["format"] == .string("molda-outbox"))
        #expect(file.objectValue?["items"]?.arrayValue?.first?.objectValue?["input"] == .object(["text": .string("a/1")]))

        let secondServer = Server()
        let second = outbox(secondServer, store: store)
        second.enqueue(Note(text: "c"), idempotencyKey: "k-3")
        let restored = await second.restore()
        #expect(restored == 2)
        await second.flush()
        // What was waiting goes first, then what was enqueued since.
        #expect(secondServer.sent.map(\.key) == ["k-1", "k-2", "k-3"])
        #expect(second.items.isEmpty)
        await settle()
        #expect(await store.data == nil)

        second.enqueue(Note(text: "d"), idempotencyKey: "k-4")
        second.clear()
        await settle()
        #expect(second.items.isEmpty)
        #expect(await store.data == nil)
    }

    @Test func aFileOfAnotherFormatIsIgnored() async {
        let store = MemoryQueryCacheStore(data: Data(#"{"format":"other","version":1,"items":[]}"#.utf8))
        let box = outbox(Server(), store: store)
        #expect(await box.restore() == 0)
    }
}

@Suite("Idempotency keys")
struct IdempotencyKeyTests {
    @Test func aNewKeyIsALowercaseUUIDEachTime() {
        let first = HTTPRequest.newIdempotencyKey()
        #expect(UUID(uuidString: first) != nil)
        #expect(first == first.lowercased())
        #expect(first != HTTPRequest.newIdempotencyKey())
        #expect(HTTPRequest.idempotencyKeyHeader == "Idempotency-Key")
    }
}
