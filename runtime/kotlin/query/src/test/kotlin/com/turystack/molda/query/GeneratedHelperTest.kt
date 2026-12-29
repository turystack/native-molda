package com.turystack.molda.query

import com.turystack.molda.runtime.ApiException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.Serializable
import kotlin.test.Test
import kotlin.test.assertEquals

// The helpers molda/kotlin-query writes on each tag API, one line each, as ARCHITECTURE.md ("The generated helpers")
// shows them: this file proves they compile and work as written.

// Public, as a generated tag API is: the helpers are public extensions of it. Serializable, as a generated answer is.
@Serializable
data class RoleList(val data: List<String>, val nextCursor: String?)

class RoleApi(private val pages: Map<String, RoleList>) {
    suspend fun listRoles(cursor: String? = null, limit: Int? = null): RoleList = pages[cursor ?: ""] ?: throw ApiException(404, null, "No page")

    suspend fun createRole(body: String): String = body
}

// The generator writes these in `<Tag>ApiQueries.kt`.
public fun RoleApi.listRolesQuery(cursor: String? = null, limit: Int? = null): QueryRequest<RoleList> =
    QueryRequest(QueryKey(listOf("role", "listRoles"), mapOf("cursor" to cursor, "limit" to limit)), RoleList.serializer()) { listRoles(cursor = cursor, limit = limit) }

public fun RoleApi.listRolesInfiniteQuery(limit: Int? = null): InfiniteQueryRequest<RoleList, String> =
    InfiniteQueryRequest(
        QueryKey(listOf("role", "listRoles", "infinite"), mapOf("limit" to limit)),
        { cursor -> listRoles(cursor = cursor, limit = limit) },
        { response -> response.nextCursor },
        { response -> response.data },
        pageSerializer = RoleList.serializer(),
    )

public fun RoleApi.createRoleMutation(invalidates: List<QueryKey> = listOf(QueryKey("role"))): MutationRequest<String, String> =
    MutationRequest(invalidates) { body -> createRole(body = body) }

@OptIn(ExperimentalCoroutinesApi::class)
class GeneratedHelperTest {
    private val api = RoleApi(mapOf("" to RoleList(listOf("admin"), "2"), "2" to RoleList(listOf("member"), null)))

    @Test
    fun aReadAPagedReadAndAWriteAreOneLineEach() = runTest {
        val client = QueryClient(backgroundScope, clock = VirtualClock(this))
        assertEquals("role/listRoles?limit=20", api.listRolesQuery(limit = 20).key.description)

        val roles = client.query(api.listRolesQuery(limit = 20))
        backgroundScope.launch { roles.observe() }
        val pages = client.infiniteQuery(api.listRolesInfiniteQuery(limit = 20))
        backgroundScope.launch { pages.observe() }
        runCurrent()
        assertEquals(RoleList(listOf("admin"), "2"), roles.state.value.data)
        pages.fetchNextPage()
        runCurrent()
        assertEquals(listOf("admin", "member"), pages.state.value.items)

        // The request's own invalidates, the tag, unless the call names others.
        val create = client.mutation(api.createRoleMutation())
        assertEquals("guest", create.perform("guest"))
        assertEquals(true, client.getQueryState<RoleList>(QueryKey(listOf("role", "listRoles"), mapOf("limit" to 20)))?.isFetching)
    }
}
