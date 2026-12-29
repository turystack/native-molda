import Foundation
import Testing
@testable import MoldaQuery
import MoldaRuntime

@Suite("Query cache stores")
struct QueryCacheStoreTests {
    @Test func aFileStoreWritesReadsReplacesAndRemovesItsFile() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("molda-store-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = FileQueryCacheStore(url: directory.appendingPathComponent("nested/cache.json"))

        #expect(try await store.read() == nil, "no file is no blob")
        try await store.remove()   // removing what is not there is not an error

        try await store.write(Data("first".utf8))
        try await store.write(Data("second".utf8))
        #expect(try await store.read() == Data("second".utf8))
        #expect(try FileManager.default.contentsOfDirectory(atPath: directory.appendingPathComponent("nested").path) == ["cache.json"])

        try await store.remove()
        #expect(try await store.read() == nil)
    }

    @Test func aMemoryStoreHoldsOneBlob() async throws {
        let store = MemoryQueryCacheStore(data: Data("start".utf8))
        #expect(try await store.read() == Data("start".utf8))
        try await store.remove()
        #expect(await store.data == nil)
    }

    @Test @MainActor func selectKeepsTheCodecOfTheAnswerAsFetched() {
        let request = QueryRequest(key: QueryKey("role", "listRoles")) { ["admin", "member"] }
        let selected = request.select { $0.count }
        #expect(selected.codec != nil)
        let json = selected.codec?.encode(["admin"])
        #expect(json == .array([.string("admin")]))
        #expect(selected.codec?.decode(.array([.string("member")])) as? [String] == ["member"])
        // A read of nothing has no codec: there is nothing to keep.
        #expect(QueryRequest<Void>(key: QueryKey("health")) { () }.codec == nil)
    }

    @Test @MainActor func aClearDuringTheRestoreWinsAndTheStoreEndsRemoved() async throws {
        let key = QueryKey("role", "listRoles")
        let old = PersistedCache.write(buster: "b", records: [PersistedRecord(key: key, dataUpdatedAt: Date(), data: .string("user A"))])!
        let store = GatedStore(data: old)
        let client = QueryClient(appLifecycle: nil, connectivity: nil, persistence: QueryPersistence(store: store, buster: "b") { _ in true })

        let restoring = Task { await client.restorePersisted() }
        while await !store.isReading { await Task.yield() }
        client.clear()   // the sign-out lands while the store is read
        await store.release()

        #expect(await restoring.value == 0)
        #expect(client.inspect().restored.isEmpty)
        let query = client.query(QueryRequest(key: key) { "user B" })
        #expect(query.state.data == nil, "the last session's answer never reaches the next one")
        while await store.data != nil { await Task.yield() }
    }

    @Test @MainActor func aWriteQueuedDuringTheRestoreOfAnotherBusterIsNotRemovedAfterIt() async throws {
        let key = QueryKey("role", "listRoles")
        let old = PersistedCache.write(buster: "old", records: [PersistedRecord(key: key, dataUpdatedAt: Date(), data: .string("old build"))])!
        let store = GatedStore(data: old)
        let client = QueryClient(appLifecycle: nil, connectivity: nil, persistence: QueryPersistence(store: store, buster: "new") { _ in true })

        let restoring = Task { await client.restorePersisted() }
        while await !store.isReading { await Task.yield() }
        // This run's answer lands and is written while the old build's file is still being read.
        await client.prefetch(QueryRequest(key: key) { "fresh" })
        let persisting = Task { await client.persistNow() }
        while client.queuedWriteCount == 0 { await Task.yield() }
        await store.release()

        #expect(await restoring.value == 0)
        await persisting.value
        let written = try #require(await store.data, "the fresh write is still there")
        let records = try #require(PersistedCache.read(written, buster: "new"))
        #expect(records.map(\.data) == [.string("fresh")])
    }

    @Test @MainActor func aRestoreOfAnotherBusterWithNoWriteSinceRemovesTheStore() async throws {
        let key = QueryKey("role", "listRoles")
        let old = PersistedCache.write(buster: "old", records: [PersistedRecord(key: key, dataUpdatedAt: Date(), data: .string("old build"))])!
        let store = GatedStore(data: old)
        let client = QueryClient(appLifecycle: nil, connectivity: nil, persistence: QueryPersistence(store: store, buster: "new") { _ in true })

        let restoring = Task { await client.restorePersisted() }
        while await !store.isReading { await Task.yield() }
        await store.release()

        #expect(await restoring.value == 0)
        #expect(await store.data == nil)
    }

    @Test func aFileStoreWhoseWriteFailsLeavesNoTemporaryFile() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("molda-store-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: directory) }
        // The file's place is taken by a directory that is not empty: the write cannot replace it.
        let blocked = directory.appendingPathComponent("cache.json")
        try FileManager.default.createDirectory(at: blocked, withIntermediateDirectories: true)
        try Data("kept".utf8).write(to: blocked.appendingPathComponent("inside"))
        let store = FileQueryCacheStore(url: blocked)

        await #expect(throws: (any Error).self) { try await store.write(Data("new".utf8)) }
        #expect(try FileManager.default.contentsOfDirectory(atPath: directory.path) == ["cache.json"])
    }
}

/// A store whose read waits until `release()`.
private actor GatedStore: QueryCacheStore {
    private(set) var data: Data?
    private(set) var isReading = false
    private var gate: CheckedContinuation<Void, Never>?

    init(data: Data?) {
        self.data = data
    }

    func read() async throws -> Data? {
        isReading = true
        await withCheckedContinuation { gate = $0 }
        return data
    }

    func release() {
        gate?.resume()
        gate = nil
    }

    func write(_ data: Data) async throws { self.data = data }

    func remove() async throws { data = nil }
}
