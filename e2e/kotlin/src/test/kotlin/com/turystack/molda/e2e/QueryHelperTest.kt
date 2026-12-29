package com.turystack.molda.e2e

import com.turystack.molda.e2e.console.AcmeConsoleApi
import com.turystack.molda.e2e.console.GetConsoleRolesLimit
import com.turystack.molda.e2e.console.PostConsoleRolesBody
import com.turystack.molda.e2e.console.getConsoleRolesInfiniteQuery
import com.turystack.molda.e2e.console.getConsoleRolesQuery
import com.turystack.molda.e2e.console.getConsoleWorkspacesQuery
import com.turystack.molda.e2e.console.postConsoleRolesMutation
import com.turystack.molda.query.QueryClient
import com.turystack.molda.query.QueryKey
import com.turystack.molda.runtime.ApiException
import com.turystack.molda.runtime.ClientConfiguration
import com.turystack.molda.runtime.HttpMethod
import com.turystack.molda.runtime.HttpRequest
import com.turystack.molda.runtime.HttpResponse
import com.turystack.molda.runtime.HttpTransport
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.datetime.Clock
import kotlinx.datetime.Instant
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds

/**
 * The generated server-state helpers (pluginKotlin's `query`) on turystack-console.json, against a scripted transport
 * on the test's virtual time: what a screen gets from one line.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class QueryHelperTest {
    @Test
    fun aGeneratedQueryDedupsAndCaches() = runTest {
        val server = Scripted(answerMilliseconds = 100) { json(200, rolePage(listOf("Support"), nextCursor = null)) }
        val api = AcmeConsoleApi(server.configuration())
        val client = QueryClient(backgroundScope, clock = VirtualClock(this))

        val request = api.role.getConsoleRolesQuery(limit = GetConsoleRolesLimit.Variant1(10.0), nextCursor = "c1")
        assertEquals("role/getConsoleRoles?limit=10&next_cursor=c1", request.key.description)
        assertEquals(QueryKey(listOf("role", "getConsoleRoles"), mapOf("limit" to "10", "next_cursor" to "c1")), request.key)

        val screens = List(5) { client.query(api.role.getConsoleRolesQuery(limit = GetConsoleRolesLimit.Variant1(10.0), nextCursor = "c1")) }
        screens.forEach { screen -> backgroundScope.launch { screen.observe() } }
        runCurrent()
        assertEquals(1, server.requests.size, "five screens observing one key are one request")
        assertTrue(screens.all { it.state.value.isFetching })
        advanceTimeBy(100.milliseconds)
        runCurrent()
        assertTrue(screens.all { screen -> screen.state.value.data?.data?.map { it.name } == listOf("Support") })
        assertEquals(1, server.requests.size)
        assertEquals("https://api.example.com/api/v1/console/roles?limit=10&next_cursor=c1", server.requests.single().url)

        // Fresh for the client's 30 s: a sixth screen reads the cache.
        advanceTimeBy(10.seconds)
        val late = client.query(api.role.getConsoleRolesQuery(limit = GetConsoleRolesLimit.Variant1(10.0), nextCursor = "c1"))
        backgroundScope.launch { late.observe() }
        runCurrent()
        assertTrue(late.state.value.data != null)
        assertEquals(1, server.requests.size)

        // Other parameters are another key, fetched on its own.
        val other = client.query(api.role.getConsoleRolesQuery(limit = GetConsoleRolesLimit.Variant1(20.0), nextCursor = "c1"))
        backgroundScope.launch { other.observe() }
        advanceTimeBy(101.milliseconds)
        runCurrent()
        assertTrue(other.state.value.data != null)
        assertEquals(listOf("limit=10&next_cursor=c1", "limit=20&next_cursor=c1"), server.requests.map { it.url.substringAfter("?") })
    }

    @Test
    fun aGeneratedMutationInvalidatesItsTagsQueries() = runTest {
        val server = Scripted { request ->
            when {
                request.method == HttpMethod.Post && request.url.endsWith("/api/v1/console/roles") -> json(201, roleJson("Guest"))
                request.url.contains("/api/v1/console/roles") -> json(200, rolePage(listOf("Support"), nextCursor = null))
                request.url.contains("/api/v1/console/workspaces") -> json(200, """{"data":[],"meta":{"limit":10,"mode":"cursor","next_cursor":null}}""")
                else -> json(404, """{"code":"not_found","message":"No route","status_code":404}""")
            }
        }
        val api = AcmeConsoleApi(server.configuration())
        val client = QueryClient(backgroundScope, clock = VirtualClock(this))
        val roles = client.query(api.role.getConsoleRolesQuery())
        val workspaces = client.query(api.workspace.getConsoleWorkspacesQuery())
        backgroundScope.launch { roles.observe() }
        backgroundScope.launch { workspaces.observe() }
        runCurrent()
        assertTrue(roles.state.value.data != null && workspaces.state.value.data != null)

        val createRole = client.mutation(api.role.postConsoleRolesMutation())
        assertEquals("Guest", createRole.perform(PostConsoleRolesBody(name = "Guest", permissions = emptyList())).name)
        runCurrent()
        assertEquals(2, server.count(HttpMethod.Get, "/api/v1/console/roles"))
        assertEquals(1, server.count(HttpMethod.Get, "/api/v1/console/workspaces"), "another tag's read is left alone")
        assertFalse(roles.state.value.isFetching)

        // The default is the tag; a parameter names other prefixes.
        val touchWorkspaces = client.mutation(api.role.postConsoleRolesMutation(invalidates = listOf(QueryKey("workspace"))))
        touchWorkspaces.perform(PostConsoleRolesBody(name = "Guest", permissions = emptyList()))
        runCurrent()
        assertEquals(2, server.count(HttpMethod.Get, "/api/v1/console/workspaces"))
        assertEquals(2, server.count(HttpMethod.Get, "/api/v1/console/roles"))
    }

    @Test
    fun aGeneratedInfiniteQueryPagesThroughNextCursor() = runTest {
        val server = Scripted { request ->
            if (request.url.contains("next_cursor=c2")) {
                json(200, rolePage(listOf("Member"), nextCursor = null))
            } else {
                json(200, rolePage(listOf("Support"), nextCursor = "c2"))
            }
        }
        val api = AcmeConsoleApi(server.configuration())
        val client = QueryClient(backgroundScope, clock = VirtualClock(this))
        val request = api.role.getConsoleRolesInfiniteQuery(limit = GetConsoleRolesLimit.Variant1(1.0))
        assertEquals("role/getConsoleRoles/infinite?limit=1", request.key.description)
        assertTrue(QueryKey("role", "getConsoleRoles").matches(request.key), "the read's prefix reaches its pages")

        val roles = client.infiniteQuery(request)
        backgroundScope.launch { roles.observe() }
        runCurrent()
        assertEquals(1, roles.state.value.items.size)
        assertTrue(roles.state.value.hasNextPage)
        roles.fetchNextPage()
        runCurrent()
        assertEquals(listOf("Support", "Member"), roles.state.value.items.map { it.name })
        assertFalse(roles.state.value.hasNextPage)
        assertEquals(listOf("limit=1", "limit=1&next_cursor=c2"), server.requests.map { it.url.substringAfter("?") })
    }

    @Test
    fun anUnauthorizedGeneratedQueryEndsTheSessionOnce() = runTest {
        val server = Scripted { json(401, """{"code":"access.unauthorized","message":"Sign in again","status_code":401}""") }
        val api = AcmeConsoleApi(server.configuration())
        var expirations = 0
        val client = QueryClient(backgroundScope, sessionExpired = { expirations += 1 }, clock = VirtualClock(this))
        val roles = client.query(api.role.getConsoleRolesQuery())
        val workspaces = client.query(api.workspace.getConsoleWorkspacesQuery())
        backgroundScope.launch { roles.observe() }
        backgroundScope.launch { workspaces.observe() }
        runCurrent()
        advanceTimeBy(5.seconds)
        runCurrent()

        assertEquals(1, expirations, "two reads ending the session report it once")
        assertEquals(2, server.requests.size, "a session that ended is never retried")
        assertTrue(roles.state.value.isFailure && workspaces.state.value.isFailure)
        assertEquals(QueryClient.SESSION_ENDED_CODE, (roles.state.value.error as? ApiException)?.code)
    }
}

/** A transport that keeps every request and answers with [answer], after [answerMilliseconds] of virtual time. */
private class Scripted(private val answerMilliseconds: Long = 0, private val answer: (HttpRequest) -> HttpResponse) : HttpTransport {
    val requests = ArrayList<HttpRequest>()

    override suspend fun send(request: HttpRequest): HttpResponse {
        requests.add(request)
        if (answerMilliseconds > 0) delay(answerMilliseconds)
        return answer(request)
    }

    fun count(method: HttpMethod, path: String): Int =
        requests.count { it.method == method && it.url.substringBefore("?").endsWith(path) }

    fun configuration(): ClientConfiguration = ClientConfiguration(baseUrl = "https://api.example.com", transport = this)
}

/** The client's clock on the test's virtual time. */
@OptIn(ExperimentalCoroutinesApi::class)
private class VirtualClock(private val scope: TestScope) : Clock {
    override fun now(): Instant = Instant.fromEpochMilliseconds(1_795_348_800_000 + scope.testScheduler.currentTime)
}

private fun roleJson(name: String): String =
    """{"role_id":"01930f49-1a55-7e20-b6f3-8d2c4e7a1b00","kind":"organization","key":"${name.lowercase()}","name":"$name",""" +
        """"description":null,"permissions":[],"can":{"delete":{"allowed":true,"reason":null},"update":{"allowed":true,"reason":null}}}"""

private fun rolePage(names: List<String>, nextCursor: String?): String =
    """{"data":[${names.joinToString(",") { roleJson(it) }}],"meta":{"limit":10,"mode":"cursor","next_cursor":${nextCursor?.let { "\"$it\"" } ?: "null"}}}"""
