package com.turystack.molda.query

import com.turystack.molda.runtime.MoldaException
import kotlinx.datetime.Instant
import kotlin.time.Duration

/** Where a read stands: no answer yet, an answer, or a failure (with the last good answer kept in `data`, if any). */
public enum class QueryStatus { Pending, Success, Failure }

/**
 * What a screen shows for a read. [isFetching] is any fetch in flight, the first or a refetch; [data] stays while a
 * refetch runs and after it fails. [isPlaceholder]: [data] is not this key's answer (the placeholder, or the previous
 * request's under `keepPrevious`). [dataUpdatedAt] is when [data] was fetched or set, by the client's clock.
 */
public data class QueryState<out Value>(
    val status: QueryStatus = QueryStatus.Pending,
    val data: Value? = null,
    val error: MoldaException? = null,
    val isFetching: Boolean = false,
    val isPlaceholder: Boolean = false,
    val dataUpdatedAt: Instant? = null,
) {
    val isPending: Boolean get() = status == QueryStatus.Pending
    val isSuccess: Boolean get() = status == QueryStatus.Success
    val isFailure: Boolean get() = status == QueryStatus.Failure
}

/**
 * How one observer reads; `null` takes the client's value. [enabled] `false` keeps it from fetching on its own (a read
 * that waits for another's answer), though `refetch()` still fetches; [staleTime] is how long an answer counts as fresh
 * for it; [refetchInterval] fetches every interval while observed, fresh or not; [keepPrevious] keeps showing the
 * previous request's data while a changed request has none; [placeholder] is shown while the key has no answer, never
 * cached; [refetchOnForeground] `false` keeps the entry from being fetched when the app comes back to the foreground for
 * this observer (it counts only while the client's own `refetchOnForeground` is on).
 */
public data class QueryOptions<out Value>(
    val enabled: Boolean = true,
    val staleTime: Duration? = null,
    val refetchInterval: Duration? = null,
    val keepPrevious: Boolean = false,
    val placeholder: Value? = null,
    val retry: QueryRetry? = null,
    val refetchOnForeground: Boolean = true,
)

/** What a screen shows for a paged read: every loaded page, their items in order, and whether there is another page. */
public data class InfiniteQueryState<out Page, out Item>(
    val status: QueryStatus = QueryStatus.Pending,
    val pages: List<Page> = emptyList(),
    val items: List<Item> = emptyList(),
    val error: MoldaException? = null,
    val isFetching: Boolean = false,
    val isFetchingNextPage: Boolean = false,
    val hasNextPage: Boolean = false,
    val dataUpdatedAt: Instant? = null,
)

/** Where a write stands: not sent, in flight, done, failed. */
public enum class MutationStatus { Idle, Pending, Success, Failure }

/** The last write a [Mutation] sent: its input, and its answer or failure. */
public data class MutationState<out Input, out Output>(
    val status: MutationStatus = MutationStatus.Idle,
    val data: Output? = null,
    val error: MoldaException? = null,
    val input: Input? = null,
) {
    val isPending: Boolean get() = status == MutationStatus.Pending
}
