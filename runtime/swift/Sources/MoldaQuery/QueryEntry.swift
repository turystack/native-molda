import Foundation
import MoldaRuntime
import Observation

/// How an entry fetches: given what it holds, the new value. A plain read ignores it; a paged
/// read refetches its loaded pages from it.
typealias QueryFetcher = @MainActor @Sendable (_ current: (any Sendable)?) async throws -> any Sendable

/// One cached answer and its bookkeeping. Observers read the tracked members; the rest is the
/// client's.
@MainActor @Observable
final class QueryEntry {
    let key: QueryKey
    var data: (any Sendable)?
    var dataUpdatedAt: Date?
    var error: MoldaError?
    var status: QueryStatus = .pending
    var isFetching = false
    var isFetchingNextPage = false

    @ObservationIgnored var isInvalidated = false
    @ObservationIgnored var observers: [ObjectIdentifier: QueryObservation] = [:]
    /// How the last observer or prefetch said to fetch this key.
    @ObservationIgnored var fetcher: QueryFetcher?
    @ObservationIgnored var retry: QueryRetry?
    @ObservationIgnored var fetchTask: Task<Void, Never>?
    /// Bumped by every fetch and every cancellation: a fetch that is no longer the latest writes nothing.
    @ObservationIgnored var fetchGeneration = 0
    @ObservationIgnored var collectionTask: Task<Void, Never>?
    /// How a persisting client writes this entry's answer; set by the last request with one that
    /// met the key.
    @ObservationIgnored var codec: QueryCodec?

    init(key: QueryKey) {
        self.key = key
    }
}

/// One observer of an entry, with the options it reads by.
@MainActor
final class QueryObservation {
    let entry: QueryEntry
    var fetcher: QueryFetcher
    var staleTime: Duration?
    var enabled: Bool
    var retry: QueryRetry?
    var refetchOnForeground: Bool

    init(
        entry: QueryEntry,
        fetcher: @escaping QueryFetcher,
        staleTime: Duration?,
        enabled: Bool,
        retry: QueryRetry?,
        refetchOnForeground: Bool
    ) {
        self.entry = entry
        self.fetcher = fetcher
        self.staleTime = staleTime
        self.enabled = enabled
        self.retry = retry
        self.refetchOnForeground = refetchOnForeground
    }
}

/// What `snapshot` keeps of each entry, for `restore` to put back.
public struct QuerySnapshot: Sendable {
    struct Saved: Sendable {
        var key: QueryKey
        var data: (any Sendable)?
        var dataUpdatedAt: Date?
        var error: MoldaError?
        var status: QueryStatus
    }

    let saved: [Saved]

    /// The keys the snapshot holds.
    public var keys: [QueryKey] { saved.map(\.key) }
}

extension Duration {
    /// The duration in seconds, as `Date` arithmetic counts them.
    var timeInterval: TimeInterval {
        Double(components.seconds) + Double(components.attoseconds) / 1e18
    }
}
