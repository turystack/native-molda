import Foundation
import MoldaRuntime

/// Where a read stands: no answer yet, an answer, or a failure (with the last good answer kept in
/// `data`, if there was one).
public enum QueryStatus: String, Hashable, Sendable {
    case pending, success, failure
}

/// What a screen shows for a read. `isFetching` is any fetch in flight, the first or a refetch;
/// `data` stays while a refetch runs and after it fails.
public struct QueryState<Value: Sendable>: Sendable {
    public var status: QueryStatus
    public var data: Value?
    public var error: MoldaError?
    public var isFetching: Bool
    /// `data` is not this key's answer: the `placeholder`, or the previous request's under
    /// `keepPrevious`.
    public var isPlaceholder: Bool
    /// When `data` was fetched (or set), by the client's clock.
    public var dataUpdatedAt: Date?

    public init(
        status: QueryStatus = .pending,
        data: Value? = nil,
        error: MoldaError? = nil,
        isFetching: Bool = false,
        isPlaceholder: Bool = false,
        dataUpdatedAt: Date? = nil
    ) {
        self.status = status
        self.data = data
        self.error = error
        self.isFetching = isFetching
        self.isPlaceholder = isPlaceholder
        self.dataUpdatedAt = dataUpdatedAt
    }

    public var isPending: Bool { status == .pending }
    public var isSuccess: Bool { status == .success }
    public var isFailure: Bool { status == .failure }
}

/// How one observer reads. `nil` takes the client's value.
public struct QueryOptions<Value: Sendable>: Sendable {
    /// `false` keeps the observer from fetching on its own (a read that waits for another's
    /// answer); `refetch()` still fetches.
    public var enabled: Bool
    /// How long an answer counts as fresh for this observer.
    public var staleTime: Duration?
    /// Fetch every interval while observed, fresh or not.
    public var refetchInterval: Duration?
    /// Keep showing the previous request's data while a changed request has none.
    public var keepPrevious: Bool
    /// Shown while the key has no answer; never cached.
    public var placeholder: Value?
    public var retry: QueryRetry?
    /// `false` keeps this observer's entry from being fetched when the app comes back to the
    /// foreground (a read nobody needs fresh on return). Only counts while the client's own
    /// `refetchOnForeground` is on.
    public var refetchOnForeground: Bool

    public init(
        enabled: Bool = true,
        staleTime: Duration? = nil,
        refetchInterval: Duration? = nil,
        keepPrevious: Bool = false,
        placeholder: Value? = nil,
        retry: QueryRetry? = nil,
        refetchOnForeground: Bool = true
    ) {
        self.enabled = enabled
        self.staleTime = staleTime
        self.refetchInterval = refetchInterval
        self.keepPrevious = keepPrevious
        self.placeholder = placeholder
        self.retry = retry
        self.refetchOnForeground = refetchOnForeground
    }
}

/// What a screen shows for a paged read: every loaded page, their items in order, and whether
/// there is another page.
public struct InfiniteQueryState<Page: Sendable, Item: Sendable>: Sendable {
    public var status: QueryStatus
    public var pages: [Page]
    public var items: [Item]
    public var error: MoldaError?
    public var isFetching: Bool
    public var isFetchingNextPage: Bool
    public var hasNextPage: Bool
    public var dataUpdatedAt: Date?

    public init(
        status: QueryStatus = .pending,
        pages: [Page] = [],
        items: [Item] = [],
        error: MoldaError? = nil,
        isFetching: Bool = false,
        isFetchingNextPage: Bool = false,
        hasNextPage: Bool = false,
        dataUpdatedAt: Date? = nil
    ) {
        self.status = status
        self.pages = pages
        self.items = items
        self.error = error
        self.isFetching = isFetching
        self.isFetchingNextPage = isFetchingNextPage
        self.hasNextPage = hasNextPage
        self.dataUpdatedAt = dataUpdatedAt
    }
}

/// Where a write stands: not sent, in flight, done, failed.
public enum MutationStatus: String, Hashable, Sendable {
    case idle, pending, success, failure
}

/// The last write a `Mutation` sent: its input, and its answer or failure.
public struct MutationState<Input: Sendable, Output: Sendable>: Sendable {
    public var status: MutationStatus
    public var data: Output?
    public var error: MoldaError?
    public var input: Input?

    public init(status: MutationStatus = .idle, data: Output? = nil, error: MoldaError? = nil, input: Input? = nil) {
        self.status = status
        self.data = data
        self.error = error
        self.input = input
    }

    public var isPending: Bool { status == .pending }
}
