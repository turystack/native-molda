import Foundation
import MoldaRuntime
import Observation

/// One screen's view of a read: its `state` follows the cache under the request's key.
///
///     @State private var roles = queryClient.query(api.role.listRolesQuery(limit: 20))
///     var body: some View {
///         List(roles.state.data?.items ?? []) { … }
///             .task { await roles.observe() }
///             .refreshable { await roles.refetch() }
///     }
///
/// It observes while `observe()` runs, and is one observer however many tasks run it: starting
/// fetches when the answer is stale and `enabled`; the last observer of a key leaving cancels its
/// fetch in flight. `update(request:)` points it at another request (new parameters); with
/// `keepPrevious` the old data shows, as `isPlaceholder`, until the new key has its own.
@MainActor @Observable
public final class Query<Value: Sendable> {
    public private(set) var request: QueryRequest<Value>
    public private(set) var options: QueryOptions<Value>

    @ObservationIgnored private let client: QueryClient
    private var entry: QueryEntry
    private var previousData: Value?
    @ObservationIgnored private var observation: QueryObservation?
    @ObservationIgnored private var observerCount = 0
    @ObservationIgnored private var intervalTask: Task<Void, Never>?

    init(client: QueryClient, request: QueryRequest<Value>, options: QueryOptions<Value>) {
        self.client = client
        self.request = request
        self.options = options
        self.entry = client.entry(for: request.key, codec: request.codec)
    }

    /// What to show now.
    public var state: QueryState<Value> {
        var state = QueryState<Value>(
            status: entry.status,
            data: entry.data.flatMap(request.transform),
            error: entry.error,
            isFetching: entry.isFetching,
            dataUpdatedAt: entry.dataUpdatedAt
        )
        guard state.data == nil else { return state }
        let shown = options.keepPrevious ? previousData ?? options.placeholder : options.placeholder
        if let shown {
            state.data = shown
            state.isPlaceholder = true
            if state.status == .pending { state.status = .success }
        }
        return state
    }

    /// The same as `state`, which on Swift is always read from the cache; Kotlin's `state` is
    /// kept up to date only while collected, and its `current` reads the cache any time.
    public var current: QueryState<Value> { state }

    /// Observes until the task running it is cancelled.
    public func observe() async {
        observerCount += 1
        if observerCount == 1 { attach() }
        while !Task.isCancelled {
            try? await Task.sleep(for: .seconds(3600))
        }
        observerCount -= 1
        if observerCount == 0 { detach() }
    }

    /// Fetches now, fresh or not and enabled or not, joining a fetch in flight; returns when it
    /// ends.
    public func refetch() async {
        let entry = resolvedEntry()
        await client.fetch(entry, retry: options.retry, fetcher: fetcher).value
    }

    /// Points this observer at another request, other options, or both.
    public func update(request: QueryRequest<Value>? = nil, options: QueryOptions<Value>? = nil) {
        let isObserving = observation != nil
        if let request, request.key != self.request.key {
            previousData = state.data
            if isObserving { detach() }
            self.request = request
            self.entry = client.entry(for: request.key, codec: request.codec)
            if let options { self.options = options }
            if isObserving { attach() }
            return
        }
        if let request { self.request = request }
        if let options { self.options = options }
        guard isObserving else { return }
        detachInterval()
        if let observation {
            observation.fetcher = fetcher
            observation.staleTime = self.options.staleTime
            observation.enabled = self.options.enabled
            observation.retry = self.options.retry
            observation.refetchOnForeground = self.options.refetchOnForeground
            client.attach(observation)
        }
        attachInterval()
    }

    private var fetcher: QueryFetcher {
        let fetch = request.fetch
        return { _ in try await fetch() }
    }

    private func resolvedEntry() -> QueryEntry {
        let current = client.entry(for: request.key, codec: request.codec)
        if current !== entry { entry = current }
        return current
    }

    private func attach() {
        let observation = QueryObservation(
            entry: resolvedEntry(),
            fetcher: fetcher,
            staleTime: options.staleTime,
            enabled: options.enabled,
            retry: options.retry,
            refetchOnForeground: options.refetchOnForeground
        )
        self.observation = observation
        client.attach(observation)
        attachInterval()
    }

    private func detach() {
        detachInterval()
        guard let observation else { return }
        self.observation = nil
        client.detach(observation)
    }

    private func attachInterval() {
        guard let interval = options.refetchInterval, let observation else { return }
        let client = client
        intervalTask = Task { [weak observation] in
            while !Task.isCancelled {
                do { try await client.sleep(interval) } catch { return }
                guard let observation, !Task.isCancelled else { return }
                client.fetch(observation.entry, retry: observation.retry, fetcher: observation.fetcher)
            }
        }
    }

    private func detachInterval() {
        intervalTask?.cancel()
        intervalTask = nil
    }
}
