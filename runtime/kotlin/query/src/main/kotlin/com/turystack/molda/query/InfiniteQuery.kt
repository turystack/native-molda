package com.turystack.molda.query

import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.channelFlow
import kotlinx.coroutines.flow.stateIn
import kotlin.coroutines.coroutineContext

/**
 * One screen's view of a paged read: every loaded page and its items, and the next one on demand.
 *
 * ```kotlin
 * val roles = queryClient.infiniteQuery(api.role.listRolesInfiniteQuery(limit = 20))
 * val state by roles.state.collectAsStateWithLifecycle()
 * LazyColumn { items(state.items) { … } }
 * if (state.hasNextPage) Button(onClick = { scope.launch { roles.fetchNextPage() } }) { Text("More") }
 * ```
 *
 * The first fetch asks a `null` cursor. A refetch (stale, invalidated, `refetchInterval`) fetches the loaded pages
 * again from the first, in order, so the list stays as long as it was. Its key is fixed, so `keepPrevious` does not
 * apply.
 */
public class InfiniteQuery<Page, Item> internal constructor(
    private val client: QueryClient,
    public val request: InfiniteQueryRequest<Page, Item>,
    public val options: QueryOptions<InfinitePages<Page>>,
) {
    /** What to show, kept up to date while collected. */
    public val state: StateFlow<InfiniteQueryState<Page, Item>> =
        channelFlow {
            val observation = QueryObservation(
                client.entry(request.key, request.codec),
                refetcher(request),
                options.staleTime,
                options.enabled,
                options.retry,
                options.refetchOnForeground,
            )
            client.attach(observation)
            try {
                options.refetchInterval?.let { interval ->
                    launch {
                        while (true) {
                            delay(interval)
                            client.fetch(observation.entry, retry = observation.retry, fetcher = observation.fetcher)
                        }
                    }
                }
                observation.entry.state.collect { send(shown(it)) }
                awaitCancellation()
            } finally {
                client.detach(observation)
            }
        }.stateIn(client.scope, SharingStarted.WhileSubscribed(), shown(client.peek(request.key, request.codec)))

    /** What the cache holds now, collected or not; [state] is kept up to date only while collected. */
    public val current: InfiniteQueryState<Page, Item> get() = shown(client.peek(request.key, request.codec))

    /** Observes until the coroutine running it is cancelled: `state.collect {}`. */
    public suspend fun observe(): Nothing {
        state.collect { }
    }

    /** Fetches every loaded page again, joining a fetch in flight. */
    public suspend fun refetch() {
        client.fetch(client.entry(request.key, request.codec), retry = options.retry, fetcher = refetcher(request)).join()
    }

    /** Fetches the page after the last one and appends it; nothing while a fetch is in flight or when there is no next page. */
    public suspend fun fetchNextPage() {
        val entry = client.entry(request.key, request.codec)
        if (client.isFetching(entry) || !shown(entry.state.value).hasNextPage) return
        val request = request
        client.fetch(entry, isNextPage = true, retry = options.retry, fetcher = { current ->
            @Suppress("UNCHECKED_CAST")
            val loaded = current as? InfinitePages<Page> ?: InfinitePages()
            val cursor = loaded.pages.lastOrNull()?.let(request.nextCursor)
            val page = request.fetch(cursor)
            InfinitePages(loaded.pages + page, loaded.cursors + cursor)
        }).join()
    }

    private fun shown(entryState: EntryState): InfiniteQueryState<Page, Item> {
        @Suppress("UNCHECKED_CAST")
        val loaded = entryState.data as? InfinitePages<Page> ?: options.placeholder
        val pages = loaded?.pages.orEmpty()
        val status = if (entryState.status == QueryStatus.Pending && loaded != null) QueryStatus.Success else entryState.status
        return InfiniteQueryState(
            status = status,
            pages = pages,
            items = pages.flatMap(request.items),
            error = entryState.error,
            isFetching = entryState.isFetching,
            isFetchingNextPage = entryState.isFetchingNextPage,
            hasNextPage = pages.lastOrNull()?.let(request.nextCursor) != null,
            dataUpdatedAt = entryState.dataUpdatedAt,
        )
    }

    internal companion object {
        /** Refetches the pages `current` holds (at least one), from the first, until a page has no next cursor. */
        fun <Page, Item> refetcher(request: InfiniteQueryRequest<Page, Item>): QueryFetcher = { current ->
            @Suppress("UNCHECKED_CAST")
            val wanted = maxOf((current as? InfinitePages<Page>)?.pages?.size ?: 0, 1)
            val pages = ArrayList<Page>()
            val cursors = ArrayList<String?>()
            var cursor: String? = null
            do {
                coroutineContext.ensureActive()
                val page = request.fetch(cursor)
                pages += page
                cursors += cursor
                cursor = request.nextCursor(page)
            } while (pages.size < wanted && cursor != null)
            InfinitePages(pages, cursors)
        }
    }
}
