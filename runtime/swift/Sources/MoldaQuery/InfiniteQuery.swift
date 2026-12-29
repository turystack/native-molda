import Foundation
import MoldaRuntime
import Observation

/// One screen's view of a paged read: every loaded page and its items, and the next one on
/// demand.
///
///     @State private var roles = queryClient.infiniteQuery(api.role.listRolesInfiniteQuery(limit: 20))
///     List(roles.state.items) { role in … }
///         .task { await roles.observe() }
///     if roles.state.hasNextPage { Button("More") { Task { await roles.fetchNextPage() } } }
///
/// The first fetch asks a `nil` cursor. A refetch (stale, invalidated, `refetchInterval`) fetches
/// the loaded pages again from the first, in order, so the list stays as long as it was. Its key
/// is fixed, so `keepPrevious` does not apply.
@MainActor @Observable
public final class InfiniteQuery<Page: Sendable, Item: Sendable> {
    public let request: InfiniteQueryRequest<Page, Item>
    public private(set) var options: QueryOptions<InfinitePages<Page>>

    @ObservationIgnored private let client: QueryClient
    private var entry: QueryEntry
    @ObservationIgnored private var observation: QueryObservation?
    @ObservationIgnored private var observerCount = 0
    @ObservationIgnored private var intervalTask: Task<Void, Never>?

    init(client: QueryClient, request: InfiniteQueryRequest<Page, Item>, options: QueryOptions<InfinitePages<Page>>) {
        self.client = client
        self.request = request
        self.options = options
        self.entry = client.entry(for: request.key, codec: request.codec)
    }

    /// What to show now.
    public var state: InfiniteQueryState<Page, Item> {
        let loaded = entry.data as? InfinitePages<Page> ?? options.placeholder
        let pages = loaded?.pages ?? []
        var status = entry.status
        if status == .pending, loaded != nil { status = .success }
        return InfiniteQueryState(
            status: status,
            pages: pages,
            items: pages.flatMap(request.items),
            error: entry.error,
            isFetching: entry.isFetching,
            isFetchingNextPage: entry.isFetchingNextPage,
            hasNextPage: pages.last.flatMap(request.nextCursor) != nil,
            dataUpdatedAt: entry.dataUpdatedAt
        )
    }

    /// The same as `state`, which on Swift is always read from the cache; Kotlin's `state` is
    /// kept up to date only while collected, and its `current` reads the cache any time.
    public var current: InfiniteQueryState<Page, Item> { state }

    /// Observes until the task running it is cancelled.
    public func observe() async {
        observerCount += 1
        if observerCount == 1 {
            let observation = QueryObservation(
                entry: resolvedEntry(),
                fetcher: Self.refetcher(of: request),
                staleTime: options.staleTime,
                enabled: options.enabled,
                retry: options.retry,
                refetchOnForeground: options.refetchOnForeground
            )
            self.observation = observation
            client.attach(observation)
            if let interval = options.refetchInterval {
                let client = client
                intervalTask = Task { [weak observation] in
                    while !Task.isCancelled {
                        do { try await client.sleep(interval) } catch { return }
                        guard let observation, !Task.isCancelled else { return }
                        client.fetch(observation.entry, retry: observation.retry, fetcher: observation.fetcher)
                    }
                }
            }
        }
        while !Task.isCancelled {
            try? await Task.sleep(for: .seconds(3600))
        }
        observerCount -= 1
        if observerCount == 0, let observation {
            intervalTask?.cancel()
            intervalTask = nil
            self.observation = nil
            client.detach(observation)
        }
    }

    /// Fetches every loaded page again, joining a fetch in flight.
    public func refetch() async {
        await client.fetch(resolvedEntry(), retry: options.retry, fetcher: Self.refetcher(of: request)).value
    }

    /// Fetches the page after the last one and appends it; nothing while a fetch is in flight or
    /// when there is no next page.
    public func fetchNextPage() async {
        let entry = resolvedEntry()
        guard entry.fetchTask == nil, state.hasNextPage else { return }
        let request = request
        await client.fetch(entry, isNextPage: true, retry: options.retry) { current in
            var loaded = current as? InfinitePages<Page> ?? InfinitePages()
            let cursor = loaded.pages.last.flatMap(request.nextCursor)
            let page = try await request.fetch(cursor)
            loaded.pages.append(page)
            loaded.cursors.append(cursor)
            return loaded
        }.value
    }

    /// Refetches the pages `current` holds (at least one), from the first, until a page has no
    /// next cursor.
    static func refetcher(of request: InfiniteQueryRequest<Page, Item>) -> QueryFetcher {
        { current in
            let wanted = max((current as? InfinitePages<Page>)?.pages.count ?? 0, 1)
            var loaded = InfinitePages<Page>()
            var cursor: String?
            repeat {
                try Task.checkCancellation()
                let page = try await request.fetch(cursor)
                loaded.pages.append(page)
                loaded.cursors.append(cursor)
                cursor = request.nextCursor(page)
            } while loaded.pages.count < wanted && cursor != nil
            return loaded
        }
    }

    private func resolvedEntry() -> QueryEntry {
        let current = client.entry(for: request.key, codec: request.codec)
        if current !== entry { entry = current }
        return current
    }
}
