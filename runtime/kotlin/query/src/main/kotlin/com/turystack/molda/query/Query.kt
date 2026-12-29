package com.turystack.molda.query

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.channelFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChangedBy
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

/**
 * One screen's view of a read: its [state] follows the cache under the request's key.
 *
 * ```kotlin
 * class RolesViewModel(queryClient: QueryClient, api: ConsoleApi) : ViewModel() {
 *     val roles = queryClient.query(api.role.listRolesQuery(limit = 20))
 *     fun refresh() = viewModelScope.launch { roles.refetch() }
 * }
 * val state by model.roles.state.collectAsStateWithLifecycle()   // or collectAsState()
 * ```
 *
 * It observes while [state] has a collector (`SharingStarted.WhileSubscribed()`), and is one observer however many
 * collect it: starting fetches when the answer is stale and `enabled`; the last observer of a key leaving cancels its
 * fetch in flight. [update] points it at another request (new parameters); with `keepPrevious` the old data shows, as
 * `isPlaceholder`, until the new key has its own. Swift's `Query` has the same members, observed by `observe()`.
 */
@OptIn(ExperimentalCoroutinesApi::class)
public class Query<Value> internal constructor(
    private val client: QueryClient,
    request: QueryRequest<Value>,
    options: QueryOptions<Value>,
) {
    private val requests = MutableStateFlow(request)
    private val optionChanges = MutableStateFlow(options)

    @Volatile private var previousData: Value? = null

    public val request: QueryRequest<Value> get() = requests.value
    public val options: QueryOptions<Value> get() = optionChanges.value

    /** What to show, kept up to date while collected. */
    public val state: StateFlow<QueryState<Value>> =
        requests.distinctUntilChangedBy { it.key }
            .flatMapLatest { observed -> observing(observed.key, observed.codec) }
            .stateIn(client.scope, SharingStarted.WhileSubscribed(), shown(client.peek(request.key, request.codec), options))

    /** What the cache holds now, collected or not; [state] is kept up to date only while collected. */
    public val current: QueryState<Value> get() = shown(client.peek(requests.value.key, requests.value.codec), optionChanges.value)

    /** Observes until the coroutine running it is cancelled: `state.collect {}`. */
    public suspend fun observe(): Nothing {
        state.collect { }
    }

    /** Fetches now, fresh or not and enabled or not, joining a fetch in flight; returns when it ends. */
    public suspend fun refetch() {
        client.fetch(client.entry(request.key, request.codec), retry = options.retry, fetcher = fetcher()).join()
    }

    /** Points this observer at another request, other options, or both. */
    public fun update(request: QueryRequest<Value>? = null, options: QueryOptions<Value>? = null) {
        // The request first: the old key's observer must not re-attach with the new options before it is replaced.
        if (request != null) {
            if (request.key != requests.value.key) previousData = current.data
            requests.value = request
        }
        if (options != null) optionChanges.value = options
    }

    /** Fetches with the request as it is when the fetch starts, so a new request of the same key is used. */
    private fun fetcher(): QueryFetcher = { requests.value.fetch() }

    private fun observing(key: QueryKey, codec: QueryCodec?): Flow<QueryState<Value>> = channelFlow {
        val first = optionChanges.value
        val observation = QueryObservation(client.entry(key, codec), fetcher(), first.staleTime, first.enabled, first.retry, first.refetchOnForeground)
        client.attach(observation)
        try {
            launch {
                optionChanges.collectLatest { options ->
                    if (options !== first) {
                        observation.fetcher = fetcher()
                        observation.staleTime = options.staleTime
                        observation.enabled = options.enabled
                        observation.retry = options.retry
                        observation.refetchOnForeground = options.refetchOnForeground
                        client.attach(observation)
                    }
                    val interval = options.refetchInterval ?: return@collectLatest
                    while (true) {
                        delay(interval)
                        client.fetch(observation.entry, retry = observation.retry, fetcher = observation.fetcher)
                    }
                }
            }
            combine(observation.entry.state, optionChanges, requests) { entryState, options, _ -> shown(entryState, options) }
                .collect { send(it) }
            awaitCancellation()
        } finally {
            client.detach(observation)
        }
    }

    private fun shown(entryState: EntryState, options: QueryOptions<Value>): QueryState<Value> {
        val data = entryState.data?.let(requests.value.transform)
        val state = QueryState(entryState.status, data, entryState.error, entryState.isFetching, dataUpdatedAt = entryState.dataUpdatedAt)
        if (data != null) return state
        val placeholder = (if (options.keepPrevious) previousData else null) ?: options.placeholder ?: return state
        val status = if (state.status == QueryStatus.Pending) QueryStatus.Success else state.status
        return state.copy(status = status, data = placeholder, isPlaceholder = true)
    }
}
