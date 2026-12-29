package com.turystack.molda.query

import com.turystack.molda.runtime.MoldaException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.datetime.Instant
import kotlin.time.Duration

/** How an entry fetches: given what it holds, the new value. A plain read ignores it; a paged read refetches from it. */
internal typealias QueryFetcher = suspend (current: Any?) -> Any?

/** What an entry holds, as observers read it. */
internal data class EntryState(
    val data: Any? = null,
    val dataUpdatedAt: Instant? = null,
    val error: MoldaException? = null,
    val status: QueryStatus = QueryStatus.Pending,
    val isFetching: Boolean = false,
    val isFetchingNextPage: Boolean = false,
)

/** One cached answer and its bookkeeping, guarded by the client's lock. */
internal class QueryEntry(val key: QueryKey) {
    val state = MutableStateFlow(EntryState())
    var isInvalidated = false
    val observers = LinkedHashSet<QueryObservation>()
    var fetcher: QueryFetcher? = null
    var retry: QueryRetry? = null
    var fetchJob: Job? = null

    /** How a persisting client writes this entry's answer; set by the last request with one that met the key. */
    var codec: QueryCodec? = null

    /** Bumped by every fetch and every cancellation: a fetch that is no longer the latest writes nothing. */
    var fetchGeneration = 0
    var collectionJob: Job? = null
}

/** One observer of an entry, with the options it reads by. */
internal class QueryObservation(
    /** Resolved again under the lock by [QueryClient.attach]: the entry the cache holds for the key. */
    @Volatile var entry: QueryEntry,
    @Volatile var fetcher: QueryFetcher,
    @Volatile var staleTime: Duration?,
    @Volatile var enabled: Boolean,
    @Volatile var retry: QueryRetry?,
    @Volatile var refetchOnForeground: Boolean,
)

/** What [QueryClient.snapshot] keeps of each entry, for [QueryClient.restore] to put back. */
public class QuerySnapshot internal constructor(internal val saved: List<Pair<QueryKey, EntryState>>) {
    /** The keys the snapshot holds. */
    public val keys: List<QueryKey> get() = saved.map { it.first }
}
