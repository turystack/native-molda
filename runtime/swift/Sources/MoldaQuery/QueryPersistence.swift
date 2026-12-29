import Foundation
import MoldaRuntime

/// Where a persisting `QueryClient` keeps its answers: one blob, read once at start, written
/// whole. Kotlin's `QueryCacheStore` has the same three calls. A store that throws is ignored:
/// the cache keeps working without it.
public protocol QueryCacheStore: Sendable {
    /// The blob, or `nil` when there is none.
    func read() async throws -> Data?
    func write(_ data: Data) async throws
    func remove() async throws
}

/// The default store: one file, written atomically, kept out of backups and, on iOS, protected
/// until the device's first unlock, off the main actor.
public struct FileQueryCacheStore: QueryCacheStore {
    public let url: URL

    public init(url: URL) {
        self.url = url
    }

    /// A file of the app's own: `Application Support/molda-query-cache.json`.
    public static func applicationSupport(fileName: String = "molda-query-cache.json") throws -> FileQueryCacheStore {
        let directory = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        return FileQueryCacheStore(url: directory.appendingPathComponent(fileName))
    }

    public func read() async throws -> Data? {
        let url = url
        return try await Task.detached {
            guard FileManager.default.fileExists(atPath: url.path) else { return nil }
            return try Data(contentsOf: url)
        }.value
    }

    public func write(_ data: Data) async throws {
        let url = url
        try await Task.detached {
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            #if os(iOS)
            try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            #else
            try data.write(to: url, options: [.atomic])
            #endif
            // An atomic write is a new file: it is kept out of backups again, every time.
            var written = url
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try written.setResourceValues(values)
        }.value
    }

    public func remove() async throws {
        let url = url
        try await Task.detached {
            guard FileManager.default.fileExists(atPath: url.path) else { return }
            try FileManager.default.removeItem(at: url)
        }.value
    }
}

/// A store in memory: for tests and previews. `data` is what it holds.
public actor MemoryQueryCacheStore: QueryCacheStore {
    public private(set) var data: Data?

    public init(data: Data? = nil) {
        self.data = data
    }

    public func read() async throws -> Data? { data }

    public func write(_ data: Data) async throws { self.data = data }

    public func remove() async throws { data = nil }
}

/// How a `QueryClient` keeps its answers across launches (ARCHITECTURE.md, "Offline
/// persistence"): in `store`, under `buster` (the app's build or schema: a store written under
/// another one is dropped whole), each answer for `maxAge` after it came, written `throttle` after a
/// change. `shouldPersist` names the keys that go to disk and has no default: an answer on disk
/// outlives the session, so writing a profile or any other personal read is a choice the app
/// makes in its own code (`{ key in key.path.first == "order" }`).
public struct QueryPersistence: Sendable {
    public var store: any QueryCacheStore
    public var buster: String
    public var maxAge: Duration
    public var throttle: Duration
    public var shouldPersist: @Sendable (QueryKey) -> Bool

    public init(
        store: any QueryCacheStore,
        buster: String,
        maxAge: Duration = .seconds(24 * 60 * 60),
        throttle: Duration = .seconds(1),
        shouldPersist: @escaping @Sendable (QueryKey) -> Bool
    ) {
        self.store = store
        self.buster = buster
        self.maxAge = maxAge
        self.throttle = throttle
        self.shouldPersist = shouldPersist
    }
}

/// How an entry's answer is written to and read from the store, as JSON.
struct QueryCodec: Sendable {
    let encode: @Sendable (any Sendable) -> JSONValue?
    let decode: @Sendable (JSONValue) -> (any Sendable)?

    static func of<Value: Codable & Sendable>(_ type: Value.Type) -> QueryCodec {
        QueryCodec(
            encode: { value in
                guard let value = value as? Value, let data = try? MoldaJSON.encoder().encode(value) else { return nil }
                return try? MoldaJSON.decoder().decode(JSONValue.self, from: data)
            },
            decode: { json in
                guard let data = try? MoldaJSON.encoder().encode(json) else { return nil }
                return try? MoldaJSON.decoder().decode(Value.self, from: data)
            }
        )
    }

    /// The loaded pages of a paged read: `{"pages":[…],"cursors":[…]}`.
    static func pages<Page: Codable & Sendable>(_ type: Page.Type) -> QueryCodec {
        let page = of(Page.self)
        return QueryCodec(
            encode: { value in
                guard let loaded = value as? InfinitePages<Page> else { return nil }
                var pages: [JSONValue] = []
                for item in loaded.pages {
                    guard let json = page.encode(item) else { return nil }
                    pages.append(json)
                }
                return .object(["pages": .array(pages), "cursors": .array(loaded.cursors.map { $0.map(JSONValue.string) ?? .null })])
            },
            decode: { json in
                guard case .object(let fields) = json, case .array(let pageValues)? = fields["pages"],
                      case .array(let cursorValues)? = fields["cursors"], pageValues.count == cursorValues.count
                else { return nil }
                var pages: [Page] = []
                for value in pageValues {
                    guard let decoded = page.decode(value) as? Page else { return nil }
                    pages.append(decoded)
                }
                var cursors: [String?] = []
                for value in cursorValues {
                    switch value {
                    case .null: cursors.append(nil)
                    case .string(let cursor): cursors.append(cursor)
                    default: return nil
                    }
                }
                return InfinitePages(pages: pages, cursors: cursors)
            }
        )
    }
}

/// One answer as the store keeps it.
struct PersistedRecord: Sendable {
    var key: QueryKey
    var dataUpdatedAt: Date
    var data: JSONValue
}

/// The store's format: `{"format":"molda-query-cache","version":1,"buster":"…","entries":[…]}`,
/// the same on Kotlin.
enum PersistedCache {
    static let format = "molda-query-cache"
    static let version = 1

    private struct File: Codable {
        struct Entry: Codable {
            var path: [String]
            var parameters: [String: [String]]
            var dataUpdatedAt: String
            var data: JSONValue
        }

        var format: String
        var version: Int
        var buster: String
        var entries: [Entry]
    }

    static func write(buster: String, records: [PersistedRecord]) -> Data? {
        let entries = records.sorted { $0.key.description < $1.key.description }.map { record in
            File.Entry(
                path: record.key.path,
                parameters: record.key.parameters,
                dataUpdatedAt: DateTimeFormat.string(from: record.dataUpdatedAt),
                data: record.data
            )
        }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return try? encoder.encode(File(format: format, version: version, buster: buster, entries: entries))
    }

    /// The records of `data`, or `nil` when it is not this format, version and `buster` (or not
    /// readable at all).
    static func read(_ data: Data, buster: String) -> [PersistedRecord]? {
        guard let file = try? JSONDecoder().decode(File.self, from: data),
              file.format == format, file.version == version, file.buster == buster
        else { return nil }
        var records: [PersistedRecord] = []
        for entry in file.entries {
            guard let updatedAt = DateTimeFormat.parse(entry.dataUpdatedAt) else { return nil }
            records.append(PersistedRecord(key: QueryKey(entry.path, entry.parameters.mapValues { $0 as (any Sendable)? }), dataUpdatedAt: updatedAt, data: entry.data))
        }
        return records
    }
}

/// A read-only picture of a `QueryClient`'s cache, for debug tooling: `QueryClient.inspect()`.
/// `lines` is the text Kotlin's `QueryCacheInspection` writes alike.
public struct QueryCacheInspection: Sendable {
    /// Every entry, sorted by key description.
    public var entries: [QueryEntryInspection]
    /// Every restored record still waiting for its request, sorted the same way.
    public var restored: [RestoredQueryInspection]

    /// `role/listRoles success observers=1 fresh persisted`, then `role/getRole?roleId=1 restored`.
    public var lines: [String] {
        entries.map(\.line) + restored.map { "\($0.key.description) restored" }
    }
}

/// One entry of `QueryCacheInspection`.
public struct QueryEntryInspection: Sendable {
    public var key: QueryKey
    public var status: QueryStatus
    /// How many observers watch it now.
    public var observers: Int
    public var isFetching: Bool
    public var hasData: Bool
    public var dataUpdatedAt: Date?
    /// Stale for one of its observers (by its own `staleTime`), or by the client's when none
    /// watches.
    public var isStale: Bool
    public var isInvalidated: Bool
    /// The next write of the store keeps it.
    public var isPersisted: Bool
    public var error: MoldaError?

    /// `role/listRoles success observers=1 fresh`, then ` fetching` and ` persisted` when they hold.
    public var line: String {
        "\(key.description) \(status.rawValue) observers=\(observers) \(isStale ? "stale" : "fresh")"
            + (isFetching ? " fetching" : "") + (isPersisted ? " persisted" : "")
    }
}

/// A restored record that no request has met yet.
public struct RestoredQueryInspection: Sendable, Hashable {
    public var key: QueryKey
    public var dataUpdatedAt: Date
}

/// What a store read hands back across a task.
@MainActor
final class DataBox {
    var data: Data?
}
