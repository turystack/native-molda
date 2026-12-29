package com.turystack.molda.query

import com.turystack.molda.runtime.ApiException
import com.turystack.molda.runtime.MoldaException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.datetime.Clock
import kotlin.time.Duration
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Duration.Companion.seconds

/**
 * The app's one cache of server answers, the native TanStack Query `QueryClient`.
 *
 * ```kotlin
 * val queryClient = QueryClient(applicationScope, sessionExpired = { session.expire() })
 * val roles = queryClient.query(api.role.listRolesQuery(limit = 20))       // in a ViewModel
 * val state by roles.state.collectAsStateWithLifecycle()                   // in Compose
 * ```
 *
 * Answers are filed by [QueryKey]. One is fresh for [staleTime] (30 seconds, the web's) and an observer does not fetch
 * it again in that time; an entry nobody observes is dropped [gcTime] (5 minutes) after its last observer went. A fetch
 * while one is in flight for the key joins it. A failure is retried by [retry] ([QueryRetry.Runtime]);
 * `access.unauthorized` is never retried and calls [sessionExpired], once until [clear]. When the app returns to the
 * foreground or the connection comes back, every observed stale entry is fetched.
 *
 * Fetches, timers and the observers' sharing run in [scope]: an application scope on Android, a test's
 * `backgroundScope` on the JVM, where `delay` runs on virtual time and [clock] reads it. Its bookkeeping is under one
 * lock, so every method is safe from any thread. Swift's `QueryClient` has the same members.
 *
 * With [persistence], its answers outlive the process: written to the store a moment after they change, read back by
 * [restorePersisted] at start (ARCHITECTURE.md, "Offline persistence"). [inspect] shows the cache to debug tooling.
 */
public class QueryClient(
    internal val scope: CoroutineScope,
    public val staleTime: Duration = 30.seconds,
    public val gcTime: Duration = 5.minutes,
    public val retry: QueryRetry = QueryRetry.Runtime,
    public val refetchOnForeground: Boolean = true,
    public val refetchOnReconnect: Boolean = true,
    appLifecycle: AppLifecycle? = null,
    connectivity: Connectivity? = null,
    private val sessionExpired: (() -> Unit)? = null,
    internal val clock: Clock = Clock.System,
    public val persistence: QueryPersistence? = null,
) {
    private val lock = Any()
    private val entries = HashMap<QueryKey, QueryEntry>()
    private var sessionHasEnded = false

    // Persistence: the records read back and not yet met by a request, the pending write, and the store's turn.
    private val restored = HashMap<QueryKey, PersistedRecord>()
    private var restoredDropJob: Job? = null
    private var persistJob: Job? = null
    private var persistGeneration = 0
    private var isClosed = false

    // How many writes the client has queued: a restore that finds another buster removes the store only when none was
    // queued while it read.
    internal var queuedWriteCount = 0
        private set

    // The last store call, which the next one waits for: reads, writes and removals land in the order they were asked.
    private var storeTail: Job? = null

    // The codec each request brought for its key, so an entry made later (setQueryData) is persisted as Swift's is.
    private val codecs = HashMap<QueryKey, QueryCodec>()

    // What OptimisticItems keeps on top of an answer: each overlay is applied to every answer a fetch brings for its
    // key, so a refetch never drops an item still being sent.
    private val overlays = HashMap<QueryKey, LinkedHashMap<Any, (Any?) -> Any?>>()

    init {
        if (refetchOnForeground && appLifecycle != null) {
            scope.launch { appLifecycle.foregrounds.collect { refetchStaleObserved(isForeground = true) } }
        }
        if (refetchOnReconnect && connectivity != null) {
            scope.launch { connectivity.reconnections.collect { refetchStaleObserved(isForeground = false) } }
        }
    }

    // Observers

    /** An observer of [request]: it fetches when observed and stale, and its `state` follows the cache. */
    public fun <Value> query(request: QueryRequest<Value>, options: QueryOptions<Value> = QueryOptions()): Query<Value> =
        Query(this, request, options)

    /** An observer of a paged read. */
    public fun <Page, Item> infiniteQuery(
        request: InfiniteQueryRequest<Page, Item>,
        options: QueryOptions<InfinitePages<Page>> = QueryOptions(),
    ): InfiniteQuery<Page, Item> = InfiniteQuery(this, request, options)

    /**
     * A write whose context [onMutate] makes before it is sent (typically a [QuerySnapshot] taken before an optimistic
     * [setQueryData]), handed to [onSuccess] or [onError] (where `restore(context)` rolls it back). On success, each
     * prefix in [invalidates] is invalidated; `null` takes the request's own (a generated helper's is its tag,
     * `QueryKey("role")`). A cancelled write calls neither: it may or may not have landed, so its
     * prefixes are invalidated and the server's answer replaces the optimistic one. A write is never retried.
     */
    public fun <Input, Output, Context> mutation(
        request: MutationRequest<Input, Output>,
        invalidates: List<QueryKey>? = null,
        onMutate: suspend (Input) -> Context,
        onSuccess: (suspend (Output, Input, Context) -> Unit)? = null,
        onError: (suspend (MoldaException, Input, Context) -> Unit)? = null,
    ): Mutation<Input, Output> {
        val invalidated = invalidates ?: request.invalidates
        return Mutation(scope) { input ->
            val context = onMutate(input)
            val output = try {
                request.perform(input)
            } catch (cancellation: CancellationException) {
                // The write may or may not have landed: the cache asks the server rather than roll back.
                invalidated.forEach(::invalidate)
                throw cancellation
            } catch (failure: Throwable) {
                val error = failure.toMoldaException()
                if (isSessionEnded(error)) reportSessionEnded()
                onError?.invoke(error, input, context)
                throw error
            }
            onSuccess?.invoke(output, input, context)
            invalidated.forEach(::invalidate)
            output
        }
    }

    /** A write with no context. */
    public fun <Input, Output> mutation(
        request: MutationRequest<Input, Output>,
        invalidates: List<QueryKey>? = null,
        onSuccess: (suspend (Output, Input) -> Unit)? = null,
        onError: (suspend (MoldaException, Input) -> Unit)? = null,
    ): Mutation<Input, Output> =
        mutation(
            request,
            invalidates,
            onMutate = { },
            onSuccess = { output, input, _ -> onSuccess?.invoke(output, input) },
            onError = { error, input, _ -> onError?.invoke(error, input) },
        )

    // Cache

    /** The value cached under [key], as fetched. The caller names its type; a value of another type is a cast failure. */
    public fun <Value> getQueryData(key: QueryKey): Value? {
        @Suppress("UNCHECKED_CAST")
        return synchronized(lock) { entries[key]?.state?.value?.data } as Value?
    }

    /** The state of the entry under [key]; `null` when nothing is cached there. */
    public fun <Value> getQueryState(key: QueryKey): QueryState<Value>? {
        val state = synchronized(lock) { entries[key]?.state?.value } ?: return null
        @Suppress("UNCHECKED_CAST")
        return QueryState(state.status, state.data as Value?, state.error, state.isFetching, dataUpdatedAt = state.dataUpdatedAt)
    }

    /** Puts [value] in the cache under [key], fresh as of now, as if it had been fetched. */
    public fun <Value> setQueryData(key: QueryKey, value: Value) {
        synchronized(lock) {
            val entry = entryLocked(key)
            entry.isInvalidated = false
            entry.state.update { it.copy(data = value, dataUpdatedAt = clock.now(), error = null, status = QueryStatus.Success) }
            schedulePersistLocked()
        }
    }

    /**
     * Replaces the value under [key] with `update(current)`; `null` leaves it as it is. [update] runs outside the
     * client's lock, so it may call the client; a write from another thread in between is overwritten.
     */
    public fun <Value> updateQueryData(key: QueryKey, update: (Value?) -> Value?) {
        val value = update(getQueryData(key)) ?: return
        setQueryData(key, value)
    }

    /** Fetches [request] into the cache unless it is fresh, and waits for it. */
    public suspend fun <Value> prefetch(request: QueryRequest<Value>) {
        val fetch = request.fetch
        prefetch(request.key, request.codec) { fetch() }
    }

    /** Fetches a paged read's first page into the cache unless it is fresh, and waits for it. */
    public suspend fun <Page, Item> prefetch(request: InfiniteQueryRequest<Page, Item>) {
        prefetch(request.key, request.codec, InfiniteQuery.refetcher(request))
    }

    /**
     * Marks every entry under [prefix] stale and fetches again, at once, the ones an enabled observer watches
     * (cancelling a fetch they had in flight, which may predate the change); the others are fetched when next observed.
     */
    public fun invalidate(prefix: QueryKey) {
        val wanted = synchronized(lock) {
            entries.values.filter { prefix.matches(it.key) }.onEach { it.isInvalidated = true }
                .filter { entry -> entry.observers.any { it.enabled } }
        }
        wanted.forEach { fetch(it, replacing = true) }
    }

    /** Cancels every fetch in flight under [prefix]; what was cached stays. */
    public fun cancel(prefix: QueryKey) {
        synchronized(lock) { entries.values.filter { prefix.matches(it.key) } }.forEach(::cancelFetch)
    }

    /** What is cached under [prefix], to put back with [restore]. */
    public fun snapshot(prefix: QueryKey): QuerySnapshot =
        synchronized(lock) { QuerySnapshot(entries.values.filter { prefix.matches(it.key) }.map { it.key to it.state.value }) }

    /** Puts back what [snapshot] kept: an optimistic change rolled back. */
    public fun restore(snapshot: QuerySnapshot) {
        synchronized(lock) {
            for ((key, saved) in snapshot.saved) {
                entryLocked(key).state.update {
                    it.copy(data = saved.data, dataUpdatedAt = saved.dataUpdatedAt, error = saved.error, status = saved.status)
                }
            }
            schedulePersistLocked()
        }
    }

    /**
     * Forgets every answer and the session's end: on sign-out and sign-in. Observed entries are emptied in place and
     * stale, the rest dropped. Nothing is fetched here (called from `sessionExpired` while screens still observe, a fetch
     * would end the session again, and again): an emptied entry is fetched on its next trigger, and a sign-in flow that
     * stays on screen calls `invalidate(QueryKey())`, which matches every key. With [persistence], the store is removed
     * at once and the restored records dropped: no answer of one session is read in the next.
     */
    public fun clear() {
        val all = synchronized(lock) { entries.values.toList() }
        all.forEach(::cancelFetch)
        synchronized(lock) {
            for (entry in all) {
                entry.collectionJob?.cancel()
                entry.collectionJob = null
                entry.isInvalidated = true
                entry.state.update { EntryState() }
            }
            entries.values.removeAll { it.observers.isEmpty() }
            sessionHasEnded = false
            restored.clear()
            restoredDropJob?.cancel()
            restoredDropJob = null
            persistJob?.cancel()
            persistJob = null
            // A write built before now is never written after it.
            persistGeneration += 1
            persistence?.let { enqueueStoreCallLocked { it.store.remove() } }
        }
    }

    /**
     * Stops this client from writing the store again: its pending write and the drop of restored records are
     * cancelled. An app that replaces its client (instead of calling [clear]) closes the old one, so it never writes
     * over the new one's file. Swift's client does the same when it is released.
     */
    public fun close() {
        synchronized(lock) {
            isClosed = true
            persistJob?.cancel()
            persistJob = null
            restoredDropJob?.cancel()
            restoredDropJob = null
            persistGeneration += 1
        }
    }

    // Persistence

    /**
     * Reads the store once, at start: drops it whole when it is another format, version or buster, drops each record
     * older than `maxAge`, and keeps the rest until a request with a serializer meets its key (its answer is decoded
     * then, stale, so the first observer shows it and fetches). A key that already holds an answer keeps it. A record
     * no request meets within [gcTime] is dropped. Returns how many records it kept; 0 without [persistence].
     */
    public suspend fun restorePersisted(): Int {
        val persistence = persistence ?: return 0
        var bytes: ByteArray? = null
        // A clear() while the store is read (a sign-out at launch) wins: nothing of the read is kept.
        val (generation, writesBefore, reading) = synchronized(lock) {
            Triple(persistGeneration, queuedWriteCount, enqueueStoreCallLocked { bytes = persistence.store.read() })
        }
        reading.join()
        val read = bytes ?: return 0
        val records = PersistedCache.read(read, persistence.buster)
        if (records == null) {
            // A write queued while the store was read replaces the file after the read: removing it then would delete
            // this run's answers.
            synchronized(lock) {
                if (generation == persistGeneration && queuedWriteCount == writesBefore) enqueueStoreCallLocked { persistence.store.remove() } else null
            }?.join()
            return 0
        }
        return synchronized(lock) {
            if (generation != persistGeneration) return 0
            val now = clock.now()
            val (kept, expired) = records.partition { now - it.dataUpdatedAt < persistence.maxAge && persistence.shouldPersist(it.key) }
            var count = 0
            for (record in kept) {
                if (entries[record.key]?.state?.value?.data != null) continue
                restored[record.key] = record
                count += 1
                entries[record.key]?.let { claimLocked(it) }
            }
            if (restored.isNotEmpty()) {
                restoredDropJob?.cancel()
                restoredDropJob = scope.launch {
                    delay(gcTime)
                    synchronized(lock) {
                        if (restored.isNotEmpty()) {
                            restored.clear()
                            schedulePersistLocked()
                        }
                        restoredDropJob = null
                    }
                }
            }
            if (expired.isNotEmpty() || count < kept.size) schedulePersistLocked()
            count
        }
    }

    /** Writes the cache to the store now, not `throttle` later: an app going to the background calls it. */
    public suspend fun persistNow() {
        if (persistence == null) return
        synchronized(lock) {
            persistJob?.cancel()
            persistJob = null
        }
        write()?.join()
    }

    /** A read-only picture of the cache, for debug tooling: it fetches, collects and changes nothing. */
    public fun inspect(): QueryCacheInspection =
        synchronized(lock) {
            QueryCacheInspection(
                entries = entries.values.sortedBy { it.key.description }.map { entry ->
                    val state = entry.state.value
                    QueryEntryInspection(
                        key = entry.key,
                        status = state.status,
                        observers = entry.observers.size,
                        isFetching = entry.fetchJob != null,
                        hasData = state.data != null,
                        dataUpdatedAt = state.dataUpdatedAt,
                        isStale = if (entry.observers.isEmpty()) isStale(entry, null) else entry.observers.any { isStale(entry, it.staleTime) },
                        isInvalidated = entry.isInvalidated,
                        isPersisted = isPersistedLocked(entry),
                        error = state.error,
                    )
                },
                restored = restored.values.sortedBy { it.key.description }.map { RestoredQueryInspection(it.key, it.dataUpdatedAt) },
            )
        }

    // Internals the observers share

    /**
     * The entry under [key], made (and set to be collected) when there is none. A [codec] is kept for persistence and
     * turns a restored record of the key into the entry's answer.
     */
    internal fun entry(key: QueryKey, codec: QueryCodec? = null): QueryEntry =
        synchronized(lock) {
            if (codec != null) codecs[key] = codec
            entryLocked(key).also { entry ->
                if (codec != null) {
                    entry.codec = codec
                    claimLocked(entry)
                }
            }
        }

    /** Whether a fetch is in flight for [entry]. */
    internal fun isFetching(entry: QueryEntry): Boolean = synchronized(lock) { entry.fetchJob != null }

    /** What the cache holds under [key] now, without making an entry, unless a restored record of the key waits for [codec]. */
    internal fun peek(key: QueryKey, codec: QueryCodec? = null): EntryState =
        synchronized(lock) {
            if (codec != null) {
                codecs[key] = codec
                entries[key]?.codec = codec
            }
            if (codec != null && key in restored) entry(key, codec).state.value else entries[key]?.state?.value
        } ?: EntryState()

    internal fun isStale(entry: QueryEntry, staleTime: Duration?): Boolean {
        val state = entry.state.value
        val updatedAt = state.dataUpdatedAt
        if (state.data == null || entry.isInvalidated || updatedAt == null) return true
        return clock.now() - updatedAt >= (staleTime ?: this.staleTime)
    }

    internal fun attach(observation: QueryObservation) {
        val (entry, wanted) = synchronized(lock) {
            // The cache's entry for the key, even when the one the observer was made with was collected meanwhile.
            val entry = entries.getOrPut(observation.entry.key) { observation.entry }
            observation.entry = entry
            entry.collectionJob?.cancel()
            entry.collectionJob = null
            entry.observers.add(observation)
            entry.fetcher = observation.fetcher
            entry.retry = observation.retry
            entry to (observation.enabled && isStale(entry, observation.staleTime))
        }
        if (wanted) fetch(entry)
    }

    internal fun detach(observation: QueryObservation) {
        val entry = observation.entry
        val isLast = synchronized(lock) {
            entry.observers.remove(observation)
            entry.observers.isEmpty()
        }
        if (!isLast) return
        cancelFetch(entry)
        synchronized(lock) { if (entry.observers.isEmpty()) scheduleCollectionLocked(entry) }
    }

    /** Starts a fetch of [entry], or hands back the one in flight. [replacing] cancels that one first and starts anew. */
    internal fun fetch(
        entry: QueryEntry,
        replacing: Boolean = false,
        isNextPage: Boolean = false,
        retry: QueryRetry? = null,
        fetcher: QueryFetcher? = null,
    ): Job {
        if (replacing) cancelFetch(entry)
        val job = synchronized(lock) {
            entry.fetchJob?.let { return it }
            val chosen = fetcher ?: entry.fetcher ?: return Job().apply { complete() }
            val generation = ++entry.fetchGeneration
            val policy = retry ?: entry.retry ?: this.retry
            entry.state.update { it.copy(isFetching = true, isFetchingNextPage = isNextPage) }
            scope.launch(start = CoroutineStart.LAZY) { run(entry, generation, chosen, policy) }.also { entry.fetchJob = it }
        }
        job.start()
        return job
    }

    internal fun cancelFetch(entry: QueryEntry) {
        val job = synchronized(lock) {
            val job = entry.fetchJob ?: return
            entry.fetchGeneration += 1
            entry.fetchJob = null
            entry.state.update { it.copy(isFetching = false, isFetchingNextPage = false) }
            job
        }
        job.cancel()
    }

    internal fun reportSessionEnded() {
        val first = synchronized(lock) { !sessionHasEnded.also { sessionHasEnded = true } }
        if (first) sessionExpired?.invoke()
    }

    // Private

    private fun entryLocked(key: QueryKey): QueryEntry =
        entries[key] ?: QueryEntry(key).also {
            it.codec = codecs[key]
            entries[key] = it
            scheduleCollectionLocked(it)
        }

    private suspend fun run(entry: QueryEntry, generation: Int, fetcher: QueryFetcher, retry: QueryRetry) {
        var failures = 0
        while (true) {
            val result = try {
                Result.success(fetcher(entry.state.value.data))
            } catch (cancellation: CancellationException) {
                if (!currentCoroutineContext().isActive) throw cancellation
                // A cancellation the fetch made for itself (a timeout of its own): it ends with nothing written.
                synchronized(lock) { if (entry.fetchGeneration == generation) finishLocked(entry) }
                return
            } catch (failure: Throwable) {
                Result.failure(failure)
            }
            var wait: Duration? = null
            var sessionEnded = false
            synchronized(lock) {
                if (entry.fetchGeneration != generation) return
                result.onSuccess { fetched ->
                    val value = overlaidLocked(fetched, entry.key)
                    entry.isInvalidated = false
                    entry.state.update { it.copy(data = value, dataUpdatedAt = clock.now(), error = null, status = QueryStatus.Success) }
                    finishLocked(entry)
                    schedulePersistLocked()
                    return
                }
                val error = result.exceptionOrNull()!!.toMoldaException()
                failures += 1
                sessionEnded = isSessionEnded(error)
                wait = if (sessionEnded) null else retry.wait(error, failures)
                if (wait == null) {
                    entry.state.update { it.copy(error = error, status = QueryStatus.Failure) }
                    finishLocked(entry)
                }
            }
            if (sessionEnded) reportSessionEnded()
            delay(wait ?: return)
        }
    }

    /** Keeps [apply] on top of every answer fetched for [key], under [owner]; null from it leaves the answer as it came. */
    internal fun setOverlay(key: QueryKey, owner: Any, apply: (Any?) -> Any?) {
        synchronized(lock) { overlays.getOrPut(key) { LinkedHashMap() }[owner] = apply }
    }

    internal fun removeOverlay(key: QueryKey, owner: Any) {
        synchronized(lock) {
            overlays[key]?.remove(owner)
            if (overlays[key]?.isEmpty() == true) overlays.remove(key)
        }
    }

    private fun overlaidLocked(value: Any?, key: QueryKey): Any? {
        var current = value
        for (apply in overlays[key]?.values.orEmpty()) current = apply(current) ?: current
        return current
    }

    private fun finishLocked(entry: QueryEntry) {
        entry.state.update { it.copy(isFetching = false, isFetchingNextPage = false) }
        entry.fetchJob = null
        if (entry.observers.isEmpty()) scheduleCollectionLocked(entry)
    }

    private suspend fun prefetch(key: QueryKey, codec: QueryCodec?, fetcher: QueryFetcher) {
        val entry = entry(key, codec)
        val running = synchronized(lock) {
            if (entry.fetcher == null) entry.fetcher = fetcher
            entry.fetchJob ?: if (isStale(entry, null)) null else return
        }
        (running ?: fetch(entry, fetcher = fetcher)).join()
    }

    /** Drops [entry] [gcTime] from now, unless an observer or a fetch holds it by then. */
    private fun scheduleCollectionLocked(entry: QueryEntry) {
        entry.collectionJob?.cancel()
        entry.collectionJob = scope.launch {
            delay(gcTime)
            synchronized(lock) {
                if (entry.observers.isEmpty() && entry.fetchJob == null && entries[entry.key] === entry) {
                    entries.remove(entry.key)
                    if (isPersistedLocked(entry)) schedulePersistLocked()
                }
            }
        }
    }

    /**
     * Fetches every observed entry that is stale for one of its enabled observers; on a return to the foreground, only
     * for an observer whose `refetchOnForeground` is on.
     */
    private fun refetchStaleObserved(isForeground: Boolean) {
        val wanted = synchronized(lock) {
            entries.values.filter { entry ->
                entry.observers.any { it.enabled && (!isForeground || it.refetchOnForeground) && isStale(entry, it.staleTime) }
            }
        }
        wanted.forEach { fetch(it) }
    }

    /** Turns the restored record of [entry]'s key into its answer, stale, when the entry has none and a codec. */
    private fun claimLocked(entry: QueryEntry) {
        val codec = entry.codec ?: return
        val record = restored.remove(entry.key) ?: return
        if (entry.state.value.data != null) return
        val value = try {
            codec.decode(record.data)
        } catch (failure: Exception) {
            // An answer of an older shape: dropped, and the next write leaves it out.
            schedulePersistLocked()
            return
        }
        entry.isInvalidated = true
        entry.state.update { it.copy(data = value, dataUpdatedAt = record.dataUpdatedAt, error = null, status = QueryStatus.Success) }
    }

    private fun isPersistedLocked(entry: QueryEntry): Boolean {
        val persistence = persistence ?: return false
        val state = entry.state.value
        return entry.codec != null && state.data != null && state.dataUpdatedAt != null && persistence.shouldPersist(entry.key)
    }

    /** Writes the cache `throttle` from now, once for every change in that time. */
    private fun schedulePersistLocked() {
        val persistence = persistence ?: return
        if (persistJob != null || isClosed) return
        persistJob = scope.launch {
            delay(persistence.throttle)
            write()?.join()
        }
    }

    /** Builds the file from the cache now and queues its write, which a [clear] in between skips. */
    private fun write(): Job? {
        val persistence = persistence ?: return null
        return synchronized(lock) {
            persistJob = null
            if (isClosed) return null
            val records = entries.values.filter(::isPersistedLocked).mapNotNull { entry ->
                val state = entry.state.value
                entry.codec?.encode?.invoke(state.data)?.let { PersistedRecord(entry.key, state.dataUpdatedAt!!, it) }
            } + restored.values.filter { record -> entries[record.key]?.state?.value?.data == null && persistence.shouldPersist(record.key) }
            val bytes = if (records.isEmpty()) null else PersistedCache.write(persistence.buster, records)
            val generation = persistGeneration
            queuedWriteCount += 1
            enqueueStoreCallLocked {
                if (synchronized(lock) { generation == persistGeneration }) {
                    if (bytes == null) persistence.store.remove() else persistence.store.write(bytes)
                }
            }
        }
    }

    /** Runs [call] after the store call before it; its failure is ignored, as the cache works without its store. */
    private fun enqueueStoreCallLocked(call: suspend () -> Unit): Job {
        val previous = storeTail
        return scope.launch {
            previous?.join()
            storeCall(call)
        }.also { storeTail = it }
    }

    /** A store call whose failure is ignored: the cache works without its store. */
    private suspend fun <T> storeCall(call: suspend () -> T): T? =
        try {
            call()
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (failure: Exception) {
            null
        }

    public companion object {
        /** The catalogue code of a session the API stopped accepting. */
        public const val SESSION_ENDED_CODE: String = "access.unauthorized"

        internal fun isSessionEnded(error: MoldaException): Boolean = (error as? ApiException)?.code == SESSION_ENDED_CODE
    }
}

/** Any failure as the runtime's: itself when it is one, else a network failure, as Swift's `MoldaError(error)` reads it. */
internal fun Throwable.toMoldaException(): MoldaException = this as? MoldaException ?: MoldaException.Network(this)
