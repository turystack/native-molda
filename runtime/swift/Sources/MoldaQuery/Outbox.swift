import Foundation
import MoldaRuntime
import Observation

/// Where a write waiting in an `Outbox` stands.
public enum OutboxItemState: String, Hashable, Sendable, Codable {
    /// Waiting for its turn, or for the connection to come back.
    case pending
    /// On its way now.
    case sending
    /// Refused (a 4xx, a validation, an answer that did not decode) or out of attempts: it waits
    /// for `retry` or `discard`.
    case failed
}

/// One write in an `Outbox`: its input, the idempotency key every send of it carries (also its
/// id), and where it stands.
public struct OutboxItem<Input: Sendable>: Sendable, Identifiable {
    public var id: String { idempotencyKey }
    public let idempotencyKey: String
    public let input: Input
    public let enqueuedAt: Date
    public internal(set) var state: OutboxItemState
    /// How many sends of it ended, this run and the ones before.
    public internal(set) var attempts: Int
    /// What the last send ended with; `nil` before any, and after a restore.
    public internal(set) var error: MoldaError?
}

/// Writes kept until they are sent: a chat's messages typed offline, sent in order when the
/// connection comes back. Opt-in: an app makes one per kind of write that may wait.
///
///     let outbox = Outbox<SendMessageBody, Message>(
///         store: FileQueryCacheStore(url: outboxFile),
///         send: { body, key in try await api.message.sendMessage(conversationId: body.conversationId, body: body, idempotencyKey: key) },
///         onSent: { item, message in messages.confirm(clientId: item.idempotencyKey, with: message) },
///         onFailed: { item, _ in messages.fail(clientId: item.idempotencyKey) }
///     )
///     await outbox.restore()                              // optional: wait for what was waiting when the app stopped
///     let item = outbox.enqueue(body)                     // sent now if it can be, else later
///
/// Rules (ARCHITECTURE.md, "Offline outbox"):
///
/// - Items are sent one at a time, in the order they were enqueued. Every send of an item carries
///   its `idempotencyKey`, so a send that landed but whose answer was lost is applied once.
/// - Enqueuing a key already in the outbox changes nothing and returns the item there.
/// - A send that got no answer, a 5xx, a 408 or a 429 leaves the item `pending` and stops the
///   flush (the order holds); it is sent again on the next flush: an `enqueue`, the connection
///   coming back, the app returning to the foreground, or `flush()`. After `maximumAttempts`
///   such ends it is `failed`.
/// - Any other failure (a 4xx, a validation, an answer that does not decode) makes it `failed`,
///   `onFailed` is called, and the flush goes on with the next item.
/// - `retry` puts a failed item back to `pending` and flushes; `discard` removes an item that is
///   not being sent. A sent item leaves the outbox and `onSent` gets the answer.
/// - With a `store`, the outbox reads it back as soon as it is made (`restore()` waits for that)
///   and writes the items after every change from then on; an item that was `sending` when the
///   app stopped comes back `pending` (its key makes the second send safe). `clear()` (sign-out)
///   empties it and removes the store.
///
/// Outside an outbox a mutation is never retried.
@MainActor @Observable
public final class Outbox<Input: Codable & Sendable, Output: Sendable> {
    public private(set) var items: [OutboxItem<Input>] = []
    public let maximumAttempts: Int

    @ObservationIgnored private let store: (any QueryCacheStore)?
    @ObservationIgnored private let now: @Sendable () -> Date
    @ObservationIgnored private let send: @MainActor (Input, _ idempotencyKey: String) async throws -> Output
    @ObservationIgnored private let onSent: (@MainActor (OutboxItem<Input>, Output) -> Void)?
    @ObservationIgnored private let onFailed: (@MainActor (OutboxItem<Input>, MoldaError) -> Void)?
    @ObservationIgnored private var flushTask: Task<Void, Never>?
    @ObservationIgnored private var storeTail: Task<Void, Never>?
    @ObservationIgnored private var generation = 0
    // The store is read once, at start; nothing is written before, so what it holds is never lost.
    @ObservationIgnored private var restoreTask: Task<Int, Never>?
    @ObservationIgnored private var isRestored = true
    @ObservationIgnored private nonisolated(unsafe) var listeners: [Task<Void, Never>] = []

    public init(
        store: (any QueryCacheStore)? = nil,
        maximumAttempts: Int = 5,
        appLifecycle: (any AppLifecycle)? = QueryClient.systemAppLifecycle,
        connectivity: (any Connectivity)? = QueryClient.systemConnectivity,
        now: @escaping @Sendable () -> Date = { Date() },
        send: @escaping @MainActor (Input, _ idempotencyKey: String) async throws -> Output,
        onSent: (@MainActor (OutboxItem<Input>, Output) -> Void)? = nil,
        onFailed: (@MainActor (OutboxItem<Input>, MoldaError) -> Void)? = nil
    ) {
        self.store = store
        self.maximumAttempts = max(1, maximumAttempts)
        self.now = now
        self.send = send
        self.onSent = onSent
        self.onFailed = onFailed
        if let appLifecycle { listen(to: appLifecycle.foregrounds) }
        if let connectivity { listen(to: connectivity.reconnections) }
        if store != nil {
            isRestored = false
            restoreTask = Task { [weak self] in await self?.readStore() ?? 0 }
        }
    }

    deinit {
        for listener in listeners { listener.cancel() }
    }

    /// Adds a write and starts a flush. A key already in the outbox returns its item unchanged.
    @discardableResult
    public func enqueue(_ input: Input, idempotencyKey: String = HTTPRequest.newIdempotencyKey()) -> OutboxItem<Input> {
        if let existing = items.first(where: { $0.idempotencyKey == idempotencyKey }) { return existing }
        let item = OutboxItem(idempotencyKey: idempotencyKey, input: input, enqueuedAt: now(), state: .pending, attempts: 0, error: nil)
        items.append(item)
        persist()
        startFlush()
        return item
    }

    /// Sends every pending item, in order, and waits; joins a flush in flight.
    public func flush() async {
        await startFlush().value
    }

    /// A failed item back to `pending`, then a flush.
    public func retry(_ idempotencyKey: String) {
        guard let index = items.firstIndex(where: { $0.idempotencyKey == idempotencyKey }),
              items[index].state == .failed
        else { return }
        items[index].state = .pending
        items[index].attempts = 0
        persist()
        startFlush()
    }

    /// Removes an item that is not being sent; `false` when there is none or it is on its way.
    @discardableResult
    public func discard(_ idempotencyKey: String) -> Bool {
        guard let index = items.firstIndex(where: { $0.idempotencyKey == idempotencyKey }),
              items[index].state != .sending
        else { return false }
        items.remove(at: index)
        persist()
        return true
    }

    /// Waits for the store to be read back, which the outbox starts on its own when it is made:
    /// the items it held go before any enqueued since, `sending` ones as `pending`, and a flush
    /// starts. Returns how many it brought back; 0 without a store.
    @discardableResult
    public func restore() async -> Int {
        await restoreTask?.value ?? 0
    }

    private func readStore() async -> Int {
        guard let store else { return 0 }
        let generation = generation
        let box = OutboxDataBox()
        await enqueueStoreCall { box.data = try await store.read() }.value
        isRestored = true
        var restored: [OutboxItem<Input>] = []
        if generation == self.generation, let data = box.data, let file = OutboxFile<Input>.read(data) {
            let known = Set(items.map(\.idempotencyKey))
            restored = file.filter { !known.contains($0.idempotencyKey) }
            items = restored + items
        }
        persist()
        if !items.isEmpty { startFlush() }
        return restored.count
    }

    /// Forgets every item and removes the store: on sign-out. A send in flight finishes, and its
    /// item is not put back.
    public func clear() {
        generation += 1
        items = []
        isRestored = true
        if let store { enqueueStoreCall { try await store.remove() } }
    }

    // MARK: Private

    @discardableResult
    private func startFlush() -> Task<Void, Never> {
        if let flushTask { return flushTask }
        let task = Task { [weak self] in
            await self?.drain()
            self?.flushTask = nil
        }
        flushTask = task
        return task
    }

    private func drain() async {
        _ = await restoreTask?.value
        while let next = items.first(where: { $0.state == .pending }) {
            let key = next.idempotencyKey
            update(key) { $0.state = .sending }
            persist()
            let outcome: Result<Output, MoldaError>
            do {
                outcome = .success(try await send(next.input, key))
            } catch {
                outcome = .failure(MoldaError(error))
            }
            guard let index = items.firstIndex(where: { $0.idempotencyKey == key }) else { continue }
            items[index].attempts += 1
            switch outcome {
            case .success(let output):
                let item = items.remove(at: index)
                persist()
                onSent?(item, output)
            case .failure(let error):
                items[index].error = error
                if case .cancelled = error {
                    items[index].state = .pending
                    persist()
                    return
                }
                if Self.isPassing(error), items[index].attempts < maximumAttempts {
                    items[index].state = .pending
                    persist()
                    return
                }
                items[index].state = .failed
                persist()
                onFailed?(items[index], error)
            }
        }
    }

    private func update(_ key: String, _ change: (inout OutboxItem<Input>) -> Void) {
        guard let index = items.firstIndex(where: { $0.idempotencyKey == key }) else { return }
        change(&items[index])
    }

    /// A failure a later send can answer differently: no answer, a 5xx, a 408 or a 429.
    static func isPassing(_ error: MoldaError) -> Bool {
        switch error {
        case .network: true
        case .api(let apiError): RetryMiddleware.isRetryable(status: apiError.status)
        case .decoding, .validation, .cancelled: false
        }
    }

    /// Writes the items now, after the store call before it; with none, removes the store.
    private func persist() {
        guard let store, isRestored else { return }
        let data = items.isEmpty ? nil : OutboxFile.write(items)
        if !items.isEmpty, data == nil { return }
        let generation = generation
        enqueueStoreCall { [weak self] in
            guard await self?.generation == generation else { return }
            if let data { try await store.write(data) } else { try await store.remove() }
        }
    }

    @discardableResult
    private func enqueueStoreCall(_ call: @escaping @MainActor @Sendable () async throws -> Void) -> Task<Void, Never> {
        let previous = storeTail
        let task = Task { @MainActor in
            await previous?.value
            try? await call()
        }
        storeTail = task
        return task
    }

    private func listen(to events: AsyncStream<Void>) {
        listeners.append(Task { [weak self] in
            for await _ in events {
                guard let self else { return }
                self.startFlush()
            }
        })
    }
}

/// The outbox's file: `{"format":"molda-outbox","version":1,"items":[…]}`.
enum OutboxFile<Input: Codable & Sendable> {
    static var format: String { "molda-outbox" }
    static var version: Int { 1 }

    private struct File: Codable {
        struct Item: Codable {
            var idempotencyKey: String
            var input: JSONValue
            var enqueuedAt: String
            var state: OutboxItemState
            var attempts: Int

            enum CodingKeys: String, CodingKey {
                case idempotencyKey = "idempotency_key"
                case input
                case enqueuedAt = "enqueued_at"
                case state
                case attempts
            }
        }

        var format: String
        var version: Int
        var items: [Item]
    }

    static func write(_ items: [OutboxItem<Input>]) -> Data? {
        var written: [File.Item] = []
        for item in items {
            guard let bytes = try? MoldaJSON.encoder().encode(item.input),
                  let input = try? MoldaJSON.decoder().decode(JSONValue.self, from: bytes)
            else { return nil }
            written.append(File.Item(
                idempotencyKey: item.idempotencyKey,
                input: input,
                enqueuedAt: DateTimeFormat.string(from: item.enqueuedAt),
                state: item.state == .sending ? .pending : item.state,
                attempts: item.attempts
            ))
        }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return try? encoder.encode(File(format: format, version: version, items: written))
    }

    /// The items of `data`, or `nil` when it is not this format and version; an item whose input
    /// no longer decodes is left out.
    static func read(_ data: Data) -> [OutboxItem<Input>]? {
        guard let file = try? JSONDecoder().decode(File.self, from: data), file.format == format, file.version == version else {
            return nil
        }
        return file.items.compactMap { item in
            guard let bytes = try? MoldaJSON.encoder().encode(item.input),
                  let input = try? MoldaJSON.decoder().decode(Input.self, from: bytes),
                  let enqueuedAt = DateTimeFormat.parse(item.enqueuedAt)
            else { return nil }
            return OutboxItem(
                idempotencyKey: item.idempotencyKey,
                input: input,
                enqueuedAt: enqueuedAt,
                state: item.state == .sending ? .pending : item.state,
                attempts: item.attempts,
                error: nil
            )
        }
    }
}

/// What a store read brings across the `@Sendable` store call.
private final class OutboxDataBox: @unchecked Sendable {
    var data: Data?
}
