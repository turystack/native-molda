import Foundation
import MoldaRuntime

/// The app's one cache of server answers, the native TanStack Query `QueryClient`.
///
///     let queryClient = QueryClient(sessionExpired: { session.expire() })
///     @State private var roles = queryClient.query(api.role.listRolesQuery(limit: 20))
///     List(roles.state.data?.items ?? []) { … }.task { await roles.observe() }
///
/// Answers are filed by `QueryKey`. One is fresh for `staleTime` (30 seconds, the web's) and an
/// observer does not fetch it again in that time; an entry nobody observes is dropped `gcTime`
/// (5 minutes) after its last observer went. A fetch while one is in flight for the key joins it.
/// A failure is retried by `retry` (`QueryRetry.runtime`); `access.unauthorized` is never retried
/// and calls `sessionExpired`, once until `clear()`. When the app returns to the foreground or the
/// connection comes back, every observed stale entry is fetched.
///
/// `now` and `sleep` are the clock, injectable as `RetryMiddleware`'s are: a test drives time by
/// hand. Everything runs on the main actor, where SwiftUI reads it.
///
/// With `persistence`, its answers outlive the process: written to the store a moment after they
/// change, read back by `restorePersisted()` at start (ARCHITECTURE.md, "Offline persistence").
/// `inspect()` shows the cache to debug tooling.
@MainActor
public final class QueryClient {
    /// The catalogue code of a session the API stopped accepting.
    public static let sessionEndedCode = "access.unauthorized"

    public let staleTime: Duration
    public let gcTime: Duration
    public let retry: QueryRetry
    public let refetchOnForeground: Bool
    public let refetchOnReconnect: Bool
    public let persistence: QueryPersistence?

    let now: @Sendable () -> Date
    let sleep: @MainActor @Sendable (Duration) async throws -> Void
    private let sessionExpired: (@MainActor () -> Void)?
    private var entries: [QueryKey: QueryEntry] = [:]
    private var sessionHasEnded = false
    private nonisolated(unsafe) var listeners: [Task<Void, Never>] = []

    // Persistence: the records read back and not yet met by a request, the pending write, and the
    // last store call, which the next one waits for.
    private var restored: [QueryKey: PersistedRecord] = [:]
    private var restoredDropTask: Task<Void, Never>?
    private nonisolated(unsafe) var persistTask: Task<Void, Never>?
    private var persistGeneration = 0
    // How many writes the client has queued: a restore that finds another buster removes the store
    // only when none was queued while it read.
    private(set) var queuedWriteCount = 0
    private var storeTail: Task<Void, Never>?

    // What `OptimisticItems` keeps on top of an answer: each overlay is applied to every answer a
    // fetch brings for its key, so a refetch never drops an item still being sent.
    private var overlays: [QueryKey: [ObjectIdentifier: @MainActor (any Sendable) -> (any Sendable)?]] = [:]

    public init(
        staleTime: Duration = .seconds(30),
        gcTime: Duration = .seconds(300),
        retry: QueryRetry = .runtime,
        refetchOnForeground: Bool = true,
        refetchOnReconnect: Bool = true,
        appLifecycle: (any AppLifecycle)? = QueryClient.systemAppLifecycle,
        connectivity: (any Connectivity)? = QueryClient.systemConnectivity,
        sessionExpired: (@MainActor () -> Void)? = nil,
        persistence: QueryPersistence? = nil,
        now: @escaping @Sendable () -> Date = { Date() },
        sleep: @escaping @MainActor @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
    ) {
        self.persistence = persistence
        self.staleTime = staleTime
        self.gcTime = gcTime
        self.retry = retry
        self.refetchOnForeground = refetchOnForeground
        self.refetchOnReconnect = refetchOnReconnect
        self.sessionExpired = sessionExpired
        self.now = now
        self.sleep = sleep
        if refetchOnForeground, let appLifecycle {
            listen(to: appLifecycle.foregrounds, isForeground: true)
        }
        if refetchOnReconnect, let connectivity {
            listen(to: connectivity.reconnections, isForeground: false)
        }
    }

    deinit {
        for listener in listeners { listener.cancel() }
        persistTask?.cancel()
    }

    /// `SystemAppLifecycle` where UIKit is, else none.
    public nonisolated static var systemAppLifecycle: (any AppLifecycle)? {
        #if canImport(UIKit)
        SystemAppLifecycle()
        #else
        nil
        #endif
    }

    /// `SystemConnectivity` where the Network framework is, else none.
    public nonisolated static var systemConnectivity: (any Connectivity)? {
        #if canImport(Network)
        SystemConnectivity()
        #else
        nil
        #endif
    }

    // MARK: Observers

    /// An observer of `request`: it fetches when observed and stale, and its `state` follows the
    /// cache.
    public func query<Value: Sendable>(_ request: QueryRequest<Value>, options: QueryOptions<Value> = .init()) -> Query<Value> {
        Query(client: self, request: request, options: options)
    }

    /// An observer of a paged read.
    public func infiniteQuery<Page: Sendable, Item: Sendable>(
        _ request: InfiniteQueryRequest<Page, Item>,
        options: QueryOptions<InfinitePages<Page>> = .init()
    ) -> InfiniteQuery<Page, Item> {
        InfiniteQuery(client: self, request: request, options: options)
    }

    /// A write whose context `onMutate` makes before it is sent (typically a `QuerySnapshot`
    /// taken before an optimistic `setQueryData`), handed to `onSuccess` or `onError` (where
    /// `restore(context)` rolls it back). On success, each prefix in `invalidates` is invalidated;
    /// `nil` takes the request's own (a generated helper's is its tag, `QueryKey("role")`).
    /// A cancelled write calls neither: it may or may not have landed, so its prefixes are
    /// invalidated and the server's answer replaces the optimistic one. A write is never retried.
    public func mutation<Input: Sendable, Output: Sendable, Context: Sendable>(
        _ request: MutationRequest<Input, Output>,
        invalidates: [QueryKey]? = nil,
        onMutate: @escaping @MainActor (Input) async -> Context,
        onSuccess: (@MainActor (Output, Input, Context) async -> Void)? = nil,
        onError: (@MainActor (MoldaError, Input, Context) async -> Void)? = nil
    ) -> Mutation<Input, Output> {
        let invalidates = invalidates ?? request.invalidates
        return Mutation { [weak self] (input: Input) async throws(MoldaError) -> Output in
            let context = await onMutate(input)
            do {
                let output = try await request.perform(input)
                await onSuccess?(output, input, context)
                for prefix in invalidates { self?.invalidate(prefix) }
                return output
            } catch {
                let failure = MoldaError(error)
                if case .cancelled = failure {
                    // The write may or may not have landed: the cache asks the server rather than roll back.
                    for prefix in invalidates { self?.invalidate(prefix) }
                    throw failure
                }
                if Self.isSessionEnded(failure) { self?.reportSessionEnded() }
                await onError?(failure, input, context)
                throw failure
            }
        }
    }

    /// A write with no context.
    public func mutation<Input: Sendable, Output: Sendable>(
        _ request: MutationRequest<Input, Output>,
        invalidates: [QueryKey]? = nil,
        onSuccess: (@MainActor (Output, Input) async -> Void)? = nil,
        onError: (@MainActor (MoldaError, Input) async -> Void)? = nil
    ) -> Mutation<Input, Output> {
        mutation(
            request,
            invalidates: invalidates,
            onMutate: { _ in () },
            onSuccess: { output, input, _ in await onSuccess?(output, input) },
            onError: { error, input, _ in await onError?(error, input) }
        )
    }

    // MARK: Cache

    /// The value cached under `key`, as fetched, when it is a `Value`.
    public func getQueryData<Value: Sendable>(_ key: QueryKey, as type: Value.Type = Value.self) -> Value? {
        entries[key]?.data as? Value
    }

    /// The state of the entry under `key`, read as `Value`; `nil` when nothing is cached there.
    public func getQueryState<Value: Sendable>(_ key: QueryKey, as type: Value.Type = Value.self) -> QueryState<Value>? {
        guard let entry = entries[key] else { return nil }
        return QueryState(
            status: entry.status,
            data: entry.data as? Value,
            error: entry.error,
            isFetching: entry.isFetching,
            dataUpdatedAt: entry.dataUpdatedAt
        )
    }

    /// Puts `value` in the cache under `key`, fresh as of now, as if it had been fetched.
    public func setQueryData<Value: Sendable>(_ key: QueryKey, _ value: Value) {
        let entry = entry(for: key)
        entry.data = value
        entry.dataUpdatedAt = now()
        entry.status = .success
        entry.error = nil
        entry.isInvalidated = false
        schedulePersist()
    }

    /// Replaces the value under `key` with `update(current)`; `nil` leaves it as it is.
    public func updateQueryData<Value: Sendable>(_ key: QueryKey, as type: Value.Type = Value.self, _ update: (Value?) -> Value?) {
        guard let value = update(getQueryData(key, as: Value.self)) else { return }
        setQueryData(key, value)
    }

    /// Fetches `request` into the cache unless it is fresh, and waits for it.
    public func prefetch<Value: Sendable>(_ request: QueryRequest<Value>) async {
        let fetch = request.fetch
        await prefetch(key: request.key, codec: request.codec) { _ in try await fetch() }
    }

    /// Fetches a paged read's first page into the cache unless it is fresh, and waits for it.
    public func prefetch<Page: Sendable, Item: Sendable>(_ request: InfiniteQueryRequest<Page, Item>) async {
        await prefetch(key: request.key, codec: request.codec, fetcher: InfiniteQuery<Page, Item>.refetcher(of: request))
    }

    /// Marks every entry under `prefix` stale and fetches again, at once, the ones an enabled
    /// observer watches (cancelling a fetch they had in flight, which may predate the change);
    /// the others are fetched when next observed.
    public func invalidate(_ prefix: QueryKey) {
        for entry in entries.values where prefix.matches(entry.key) {
            entry.isInvalidated = true
            if entry.observers.values.contains(where: \.enabled) {
                fetch(entry, replacing: true)
            }
        }
    }

    /// Cancels every fetch in flight under `prefix`; what was cached stays.
    public func cancel(_ prefix: QueryKey) {
        for entry in entries.values where prefix.matches(entry.key) {
            cancelFetch(entry)
        }
    }

    /// What is cached under `prefix`, to put back with `restore`.
    public func snapshot(_ prefix: QueryKey) -> QuerySnapshot {
        QuerySnapshot(saved: entries.values.filter { prefix.matches($0.key) }.map { entry in
            QuerySnapshot.Saved(
                key: entry.key,
                data: entry.data,
                dataUpdatedAt: entry.dataUpdatedAt,
                error: entry.error,
                status: entry.status
            )
        })
    }

    /// Puts back what `snapshot` kept: an optimistic change rolled back.
    public func restore(_ snapshot: QuerySnapshot) {
        for saved in snapshot.saved {
            let entry = entry(for: saved.key)
            entry.data = saved.data
            entry.dataUpdatedAt = saved.dataUpdatedAt
            entry.error = saved.error
            entry.status = saved.status
        }
        schedulePersist()
    }

    /// Forgets every answer and the session's end: on sign-out and sign-in. Observed entries are
    /// emptied in place and stale, the rest dropped. Nothing is fetched here (called from
    /// `sessionExpired` while screens still observe, a fetch would end the session again, and
    /// again): an emptied entry is fetched on its next trigger, and a sign-in flow that stays on
    /// screen calls `invalidate(QueryKey())`, which matches every key. With `persistence`, the store
    /// is removed at once and the restored records dropped: no answer of one session is read in the
    /// next.
    public func clear() {
        for entry in entries.values {
            cancelFetch(entry)
            entry.collectionTask?.cancel()
            entry.collectionTask = nil
            entry.data = nil
            entry.dataUpdatedAt = nil
            entry.error = nil
            entry.status = .pending
            entry.isInvalidated = true
        }
        entries = entries.filter { !$0.value.observers.isEmpty }
        sessionHasEnded = false
        restored = [:]
        restoredDropTask?.cancel()
        restoredDropTask = nil
        persistTask?.cancel()
        persistTask = nil
        // A write built before now is never written after it.
        persistGeneration += 1
        if let store = persistence?.store {
            enqueueStoreCall { try await store.remove() }
        }
    }

    // MARK: Persistence

    /// Reads the store once, at start: drops it whole when it is another format, version or
    /// buster, drops each record older than `maxAge`, and keeps the rest until a request with a
    /// codec meets its key (its answer is decoded then, stale, so the first observer shows it and
    /// fetches). A key that already holds an answer keeps it. A record no request meets within
    /// `gcTime` is dropped. Returns how many records it kept; 0 without `persistence`.
    @discardableResult
    public func restorePersisted() async -> Int {
        guard let persistence else { return 0 }
        let store = persistence.store
        // A clear() while the store is read (a sign-out at launch) wins: nothing of the read is kept.
        let generation = persistGeneration
        let writesBefore = queuedWriteCount
        let box = DataBox()
        await enqueueStoreCall { box.data = try await store.read() }.value
        guard generation == persistGeneration, let data = box.data else { return 0 }
        guard let records = PersistedCache.read(data, buster: persistence.buster) else {
            // A write queued while the store was read replaces the file after the read: removing it
            // then would delete this run's answers.
            if queuedWriteCount == writesBefore {
                await enqueueStoreCall { try await store.remove() }.value
            }
            return 0
        }
        let current = now()
        var count = 0
        var dropped = false
        for record in records {
            guard current.timeIntervalSince(record.dataUpdatedAt) < persistence.maxAge.timeInterval,
                  persistence.shouldPersist(record.key)
            else {
                dropped = true
                continue
            }
            guard entries[record.key]?.data == nil else {
                dropped = true
                continue
            }
            restored[record.key] = record
            count += 1
            if let entry = entries[record.key] { claim(entry) }
        }
        if !restored.isEmpty {
            restoredDropTask?.cancel()
            let gcTime = gcTime
            restoredDropTask = Task { [weak self] in
                do { try await self?.sleep(gcTime) } catch { return }
                guard let self, !Task.isCancelled else { return }
                self.restoredDropTask = nil
                guard !self.restored.isEmpty else { return }
                self.restored = [:]
                self.schedulePersist()
            }
        }
        if dropped { schedulePersist() }
        return count
    }

    /// Writes the cache to the store now, not `throttle` later: an app going to the background
    /// calls it.
    public func persistNow() async {
        guard persistence != nil else { return }
        persistTask?.cancel()
        persistTask = nil
        await write().value
    }

    /// A read-only picture of the cache, for debug tooling: it fetches, collects and changes
    /// nothing.
    public func inspect() -> QueryCacheInspection {
        QueryCacheInspection(
            entries: entries.values.sorted { $0.key.description < $1.key.description }.map { entry in
                QueryEntryInspection(
                    key: entry.key,
                    status: entry.status,
                    observers: entry.observers.count,
                    isFetching: entry.fetchTask != nil,
                    hasData: entry.data != nil,
                    dataUpdatedAt: entry.dataUpdatedAt,
                    isStale: entry.observers.isEmpty
                        ? isStale(entry, staleTime: nil)
                        : entry.observers.values.contains { isStale(entry, staleTime: $0.staleTime) },
                    isInvalidated: entry.isInvalidated,
                    isPersisted: isPersisted(entry),
                    error: entry.error
                )
            },
            restored: restored.values.sorted { $0.key.description < $1.key.description }.map {
                RestoredQueryInspection(key: $0.key, dataUpdatedAt: $0.dataUpdatedAt)
            }
        )
    }

    // MARK: Internals the observers share

    /// The entry under `key`, made (and set to be collected) when there is none. A `codec` is
    /// kept for persistence and turns a restored record of the key into the entry's answer.
    func entry(for key: QueryKey, codec: QueryCodec? = nil) -> QueryEntry {
        let entry: QueryEntry
        if let existing = entries[key] {
            entry = existing
        } else {
            entry = QueryEntry(key: key)
            entries[key] = entry
            scheduleCollection(of: entry)
        }
        if let codec {
            entry.codec = codec
            claim(entry)
        }
        return entry
    }

    /// Whether `entry` needs fetching for an observer whose answers stay fresh for `staleTime`.
    func isStale(_ entry: QueryEntry, staleTime: Duration?) -> Bool {
        guard entry.data != nil, !entry.isInvalidated, let updatedAt = entry.dataUpdatedAt else { return true }
        return now().timeIntervalSince(updatedAt) >= (staleTime ?? self.staleTime).timeInterval
    }

    func attach(_ observation: QueryObservation) {
        let entry = observation.entry
        if entries[entry.key] == nil { entries[entry.key] = entry }
        entry.collectionTask?.cancel()
        entry.collectionTask = nil
        entry.observers[ObjectIdentifier(observation)] = observation
        entry.fetcher = observation.fetcher
        entry.retry = observation.retry
        if observation.enabled, isStale(entry, staleTime: observation.staleTime) {
            fetch(entry)
        }
    }

    func detach(_ observation: QueryObservation) {
        let entry = observation.entry
        entry.observers.removeValue(forKey: ObjectIdentifier(observation))
        guard entry.observers.isEmpty else { return }
        cancelFetch(entry)
        scheduleCollection(of: entry)
    }

    /// Starts a fetch of `entry`, or hands back the one in flight. `replacing` cancels that one
    /// first and starts anew.
    @discardableResult
    func fetch(
        _ entry: QueryEntry,
        replacing: Bool = false,
        isNextPage: Bool = false,
        retry: QueryRetry? = nil,
        fetcher: QueryFetcher? = nil
    ) -> Task<Void, Never> {
        if let running = entry.fetchTask {
            guard replacing else { return running }
            cancelFetch(entry)
        }
        guard let fetcher = fetcher ?? entry.fetcher else { return Task {} }
        entry.fetchGeneration += 1
        let generation = entry.fetchGeneration
        let retry = retry ?? entry.retry ?? self.retry
        entry.isFetching = true
        entry.isFetchingNextPage = isNextPage
        let task = Task { [weak self] () -> Void in
            await self?.run(entry, generation: generation, fetcher: fetcher, retry: retry)
        }
        entry.fetchTask = task
        return task
    }

    func cancelFetch(_ entry: QueryEntry) {
        guard let task = entry.fetchTask else { return }
        entry.fetchGeneration += 1
        entry.fetchTask = nil
        entry.isFetching = false
        entry.isFetchingNextPage = false
        task.cancel()
    }

    /// Keeps `apply` on top of every answer fetched for `key`, under `owner`; `nil` from it leaves
    /// the answer as it came.
    func setOverlay(for key: QueryKey, owner: ObjectIdentifier, _ apply: @escaping @MainActor (any Sendable) -> (any Sendable)?) {
        overlays[key, default: [:]][owner] = apply
    }

    func removeOverlay(for key: QueryKey, owner: ObjectIdentifier) {
        overlays[key]?.removeValue(forKey: owner)
        if overlays[key]?.isEmpty == true { overlays.removeValue(forKey: key) }
    }

    private func overlaid(_ value: any Sendable, for key: QueryKey) -> any Sendable {
        guard let applied = overlays[key] else { return value }
        var current = value
        for apply in applied.values {
            if let changed = apply(current) { current = changed }
        }
        return current
    }

    static func isSessionEnded(_ error: MoldaError) -> Bool {
        error.apiError?.code == sessionEndedCode
    }

    func reportSessionEnded() {
        guard !sessionHasEnded else { return }
        sessionHasEnded = true
        sessionExpired?()
    }

    // MARK: Private

    private func run(_ entry: QueryEntry, generation: Int, fetcher: QueryFetcher, retry: QueryRetry) async {
        var failures = 0
        while true {
            do {
                let value = try await fetcher(entry.data)
                guard entry.fetchGeneration == generation, !Task.isCancelled else { return }
                entry.data = overlaid(value, for: entry.key)
                entry.dataUpdatedAt = now()
                entry.error = nil
                entry.status = .success
                entry.isInvalidated = false
                schedulePersist()
                break
            } catch {
                guard entry.fetchGeneration == generation, !Task.isCancelled else { return }
                let failure = MoldaError(error)
                if case .cancelled = failure { break }
                failures += 1
                let sessionEnded = Self.isSessionEnded(failure)
                if !sessionEnded, let wait = retry.wait(after: failure, failures: failures) {
                    do { try await sleep(wait) } catch { return }
                    guard entry.fetchGeneration == generation else { return }
                    continue
                }
                entry.error = failure
                entry.status = .failure
                finish(entry)
                // After the bookkeeping: the hook may clear or invalidate, and nothing here undoes it.
                if sessionEnded { reportSessionEnded() }
                return
            }
        }
        finish(entry)
    }

    private func finish(_ entry: QueryEntry) {
        entry.isFetching = false
        entry.isFetchingNextPage = false
        entry.fetchTask = nil
        if entry.observers.isEmpty { scheduleCollection(of: entry) }
    }

    private func prefetch(key: QueryKey, codec: QueryCodec?, fetcher: @escaping QueryFetcher) async {
        let entry = entry(for: key, codec: codec)
        if entry.fetcher == nil { entry.fetcher = fetcher }
        guard isStale(entry, staleTime: nil) || entry.fetchTask != nil else { return }
        await fetch(entry, fetcher: entry.fetchTask == nil ? fetcher : nil).value
    }

    /// Drops `entry` `gcTime` from now, unless an observer or a fetch holds it by then.
    private func scheduleCollection(of entry: QueryEntry) {
        entry.collectionTask?.cancel()
        let gcTime = gcTime
        entry.collectionTask = Task { [weak self, weak entry] in
            do { try await self?.sleep(gcTime) } catch { return }
            guard let self, let entry, !Task.isCancelled, entry.observers.isEmpty, entry.fetchTask == nil,
                  self.entries[entry.key] === entry
            else { return }
            self.entries.removeValue(forKey: entry.key)
            if self.isPersisted(entry) { self.schedulePersist() }
        }
    }

    /// Turns the restored record of `entry`'s key into its answer, stale, when the entry has none
    /// and a codec.
    private func claim(_ entry: QueryEntry) {
        guard let codec = entry.codec, let record = restored.removeValue(forKey: entry.key), entry.data == nil else { return }
        guard let value = codec.decode(record.data) else {
            // An answer of an older shape: dropped, and the next write leaves it out.
            schedulePersist()
            return
        }
        entry.data = value
        entry.dataUpdatedAt = record.dataUpdatedAt
        entry.error = nil
        entry.status = .success
        entry.isInvalidated = true
    }

    private func isPersisted(_ entry: QueryEntry) -> Bool {
        guard let persistence, entry.codec != nil, entry.data != nil, entry.dataUpdatedAt != nil else { return false }
        return persistence.shouldPersist(entry.key)
    }

    /// Writes the cache `throttle` from now, once for every change in that time.
    private func schedulePersist() {
        guard let persistence, persistTask == nil else { return }
        let throttle = persistence.throttle
        persistTask = Task { [weak self] in
            do { try await self?.sleep(throttle) } catch { return }
            guard let self, !Task.isCancelled else { return }
            await self.write().value
        }
    }

    /// Builds the file from the cache now and writes it, unless a `clear()` comes in between.
    @discardableResult
    private func write() -> Task<Void, Never> {
        persistTask = nil
        guard let persistence else { return Task {} }
        var records: [PersistedRecord] = []
        for entry in entries.values where isPersisted(entry) {
            guard let data = entry.data, let updatedAt = entry.dataUpdatedAt, let json = entry.codec?.encode(data) else { continue }
            records.append(PersistedRecord(key: entry.key, dataUpdatedAt: updatedAt, data: json))
        }
        records += restored.values.filter { entries[$0.key]?.data == nil && persistence.shouldPersist($0.key) }
        let bytes = records.isEmpty ? nil : PersistedCache.write(buster: persistence.buster, records: records)
        // A cache that could not be written leaves the store as it was, never removes it.
        if !records.isEmpty, bytes == nil { return Task {} }
        let generation = persistGeneration
        let store = persistence.store
        queuedWriteCount += 1
        return enqueueStoreCall { [weak self] in
            guard await self?.persistGeneration == generation else { return }
            if let bytes { try await store.write(bytes) } else { try await store.remove() }
        }
    }

    /// Runs `call` after the store call before it, whose failure is ignored: the cache works
    /// without its store.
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

    private func listen(to events: AsyncStream<Void>, isForeground: Bool) {
        listeners.append(Task { [weak self] in
            for await _ in events {
                guard let self else { return }
                self.refetchStaleObserved(isForeground: isForeground)
            }
        })
    }

    /// Fetches every observed entry that is stale for one of its enabled observers; on a return to
    /// the foreground, only for an observer whose `refetchOnForeground` is on.
    private func refetchStaleObserved(isForeground: Bool) {
        for entry in entries.values {
            let isWanted = entry.observers.values.contains { observer in
                observer.enabled && (!isForeground || observer.refetchOnForeground)
                    && isStale(entry, staleTime: observer.staleTime)
            }
            if isWanted { fetch(entry) }
        }
    }
}
