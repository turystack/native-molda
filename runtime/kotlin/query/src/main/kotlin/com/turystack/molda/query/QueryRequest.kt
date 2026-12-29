package com.turystack.molda.query

import kotlinx.serialization.KSerializer

/**
 * A read as a value: the [key] its answer is cached under and how to fetch it. A generated helper returns one, and
 * needs no client to do it:
 *
 * ```kotlin
 * public fun listRolesQuery(limit: Int? = null): QueryRequest<RoleList> =
 *     QueryRequest(QueryKey(listOf("role", "listRoles"), mapOf("limit" to limit))) { listRoles(limit = limit) }
 * ```
 *
 * The cache keeps the answer as fetched; [select] maps it for one observer. Given its answer's serializer (every
 * generated helper passes it), a persisting [QueryClient] keeps the answer across launches ("Offline persistence").
 */
public class QueryRequest<Value> private constructor(
    public val key: QueryKey,
    internal val fetch: suspend () -> Any?,
    internal val transform: (Any?) -> Value?,
    internal val codec: QueryCodec?,
) {
    public constructor(key: QueryKey, fetch: suspend () -> Value) : this(key, { fetch() }, {
        @Suppress("UNCHECKED_CAST")
        it as Value?
    }, null)

    /** A read whose answer a persisting [QueryClient] can write with [serializer] and read back. */
    public constructor(key: QueryKey, serializer: KSerializer<Value>, fetch: suspend () -> Value) : this(key, { fetch() }, {
        @Suppress("UNCHECKED_CAST")
        it as Value?
    }, QueryCodec.of(serializer))

    /**
     * The same read, observed as a part of its answer: `request.select { it.items }`. Observers of one key share one
     * answer, and it keeps the answer's serializer, as the cache keeps the answer as fetched.
     */
    public fun <Selected> select(selector: (Value) -> Selected): QueryRequest<Selected> {
        val transform = transform
        return QueryRequest(key, fetch, { raw -> transform(raw)?.let(selector) }, codec)
    }
}

/**
 * A read answered a page at a time, by cursor (`x-pagination`): the first page is asked with a `null` cursor, the next
 * with [nextCursor] of the last page, until it is `null`.
 *
 * ```kotlin
 * InfiniteQueryRequest(
 *     key = QueryKey(listOf("role", "listRoles", "infinite"), mapOf("limit" to limit)),
 *     fetch = { cursor -> listRoles(cursor = cursor, limit = limit) },
 *     nextCursor = { it.nextCursor },
 *     items = { it.data },
 * )
 * ```
 */
public class InfiniteQueryRequest<Page, Item>(
    public val key: QueryKey,
    public val fetch: suspend (cursor: String?) -> Page,
    public val nextCursor: (Page) -> String?,
    public val items: (Page) -> List<Item>,
    /** How a persisting [QueryClient] writes a page and reads it back; the generated helpers pass it. */
    public val pageSerializer: KSerializer<Page>? = null,
) {
    internal val codec: QueryCodec? = pageSerializer?.let { QueryCodec.pages(it) }
}

/**
 * A write as a value: what it sends, and the prefixes whose reads it changes ([invalidates], applied once it succeeds,
 * or is cancelled, since it may have landed). A generated helper invalidates its tag unless told otherwise;
 * [QueryClient.mutation] may override it.
 *
 * ```kotlin
 * public fun createRoleMutation(invalidates: List<QueryKey> = listOf(QueryKey("role"))): MutationRequest<CreateRoleBody, Role> =
 *     MutationRequest(invalidates) { body -> createRole(body) }
 * ```
 */
public class MutationRequest<Input, Output>(
    public val invalidates: List<QueryKey> = emptyList(),
    public val perform: suspend (Input) -> Output,
)

/** The pages an infinite read has loaded, as the cache keeps them: each page and the cursor it was asked with. */
public data class InfinitePages<Page>(val pages: List<Page> = emptyList(), val cursors: List<String?> = emptyList())
