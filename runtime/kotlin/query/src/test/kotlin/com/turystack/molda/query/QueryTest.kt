package com.turystack.molda.query

import com.turystack.molda.runtime.ApiException
import com.turystack.molda.runtime.DateTimeFormat
import com.turystack.molda.runtime.Field
import com.turystack.molda.runtime.MoldaException
import com.turystack.molda.runtime.OpenEnum
import com.turystack.molda.runtime.OpenEnumUnknown
import com.turystack.molda.runtime.ValidationException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import java.io.IOException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds

private sealed interface RoleStatus : OpenEnum<String> {
    data object Active : RoleStatus { override val raw: String = "active"; override val labelKey: String = "role.enums.RoleStatus.active" }
    data class Unknown(override val raw: String) : RoleStatus, OpenEnumUnknown<String>
}

class QueryKeyTest {
    @Test
    fun parametersAreWrittenAsTheRequestWritesThem() {
        val key = QueryKey(
            listOf("role", "listRoles"),
            mapOf(
                "limit" to 20,
                "cursor" to null,
                "status" to listOf(RoleStatus.Active, RoleStatus.Unknown("gone")),
                "price" to 1.0,
                "since" to DateTimeFormat.parse("2026-01-01T10:00:00Z"),
                "owner" to Field.Null,
                "team" to Field.Absent,
                "archived" to false,
            ),
        )
        assertEquals(
            mapOf(
                "limit" to listOf("20"),
                "status" to listOf("active", "gone"),
                "price" to listOf("1"),
                "since" to listOf("2026-01-01T10:00:00.000Z"),
                "owner" to listOf("null"),
                "archived" to listOf("false"),
            ),
            key.parameters,
        )
        assertEquals(
            "role/listRoles?archived=false&limit=20&owner=null&price=1&since=2026-01-01T10:00:00.000Z&status=active&status=gone",
            key.description,
        )
    }

    @Test
    fun twoReadsWithTheSameTextAreOneKey() {
        assertEquals(QueryKey(listOf("pet", "getPet"), mapOf("petId" to 1)), QueryKey(listOf("pet", "getPet"), mapOf("petId" to "1")))
        assertEquals(QueryKey(listOf("pet", "listPets"), mapOf("a" to 1, "b" to 2)), QueryKey(listOf("pet", "listPets"), mapOf("b" to 2, "a" to 1)))
        assertNotEquals(QueryKey(listOf("pet", "listPets"), mapOf("ids" to listOf(1, 2))), QueryKey(listOf("pet", "listPets"), mapOf("ids" to listOf(2, 1))))
        assertEquals(QueryKey(listOf("pet", "listPets"), mapOf("limit" to null)), QueryKey("pet", "listPets"))
    }

    @Test
    fun aPrefixMatchesByPathAndByEveryGivenParameter() {
        val key = QueryKey(listOf("role", "getRole"), mapOf("roleId" to 1, "include" to "members"))
        assertTrue(QueryKey("role").matches(key))
        assertTrue(QueryKey("role", "getRole").matches(key))
        assertTrue(QueryKey(listOf("role", "getRole"), mapOf("roleId" to 1)).matches(key))
        assertFalse(QueryKey(listOf("role", "getRole"), mapOf("roleId" to 2)).matches(key))
        assertFalse(QueryKey("role", "getRole", "infinite").matches(key))
        assertFalse(QueryKey("pet").matches(key))
        assertTrue(QueryKey("role", "getRole").matches(key.appending("infinite")))
    }
}

class QueryRetryTest {
    private fun api(status: Int, retryAfterSeconds: Int? = null) = ApiException(status, null, "HTTP $status", retryAfter = retryAfterSeconds?.seconds)

    @Test
    fun runtimeRetriesOnceWhenAnotherAttemptCanAnswerDifferently() {
        val retry = QueryRetry.Runtime
        assertEquals(1000.milliseconds, retry.wait(MoldaException.Network(IOException()), 1))
        assertEquals(1000.milliseconds, retry.wait(api(503), 1))
        assertEquals(2.seconds, retry.wait(api(500, 2), 1))
        assertEquals(5.seconds, retry.wait(api(503, 5), 1))
        assertNull(retry.wait(api(503, 6), 1))
        assertEquals(1000.milliseconds, retry.wait(api(408), 1))
        assertEquals(3.seconds, retry.wait(api(429, 3), 1))
        assertNull(retry.wait(api(503), 2))
        assertNull(retry.wait(MoldaException.Network(IOException()), 2))
        for (status in listOf(400, 401, 403, 404, 409, 422)) assertNull(retry.wait(api(status), 1), "status $status")
        assertNull(retry.wait(MoldaException.Decoding(IOException()), 1))
        assertNull(retry.wait(ValidationException(emptyList()), 1))
        assertNull(QueryRetry.Never.wait(api(503), 1))
    }
}

private data class RolePage(val data: List<String>, val nextCursor: String?)

@OptIn(ExperimentalCoroutinesApi::class)
class QueryClientTest {
    private var calls = 0

    private fun TestScope.client(sessionExpired: (() -> Unit)? = null) =
        QueryClient(backgroundScope, sessionExpired = sessionExpired, clock = VirtualClock(this))

    private fun rolesRequest(roles: List<String> = listOf("admin", "member")) =
        QueryRequest(QueryKey("role", "listRoles")) {
            calls += 1
            delay(100)
            roles
        }

    @Test
    fun fiveConcurrentRefetchesAreOneCall() = runTest {
        val client = client()
        val queries = List(5) { client.query(rolesRequest()) }
        val refetches = queries.map { query -> launch { query.refetch() } }
        advanceTimeBy(100)
        runCurrent()
        refetches.forEach { it.join() }
        assertEquals(1, calls)
        assertEquals(listOf("admin", "member"), client.getQueryData<List<String>>(QueryKey("role", "listRoles")))
    }

    @Test
    fun selectMapsForOneObserverAndTheCacheKeepsTheAnswer() = runTest {
        val client = client()
        val roles = client.query(rolesRequest())
        val count = client.query(rolesRequest().select { it.size })
        backgroundScope.launch { roles.observe() }
        backgroundScope.launch { count.observe() }
        advanceTimeBy(100)
        runCurrent()
        assertEquals(1, calls)
        assertEquals(listOf("admin", "member"), roles.state.value.data)
        assertEquals(2, count.state.value.data)
        assertEquals(listOf("admin", "member"), client.getQueryData<List<String>>(QueryKey("role", "listRoles")))
    }

    @Test
    fun aNewRequestOfTheSameKeyIsUsedAtOnce() = runTest {
        val client = client()
        client.setQueryData(QueryKey("role", "listRoles"), listOf("admin", "member"))
        val roles = client.query(rolesRequest().select { it.size })
        backgroundScope.launch { roles.observe() }
        runCurrent()
        assertEquals(2, roles.state.value.data)
        roles.update(request = rolesRequest(listOf("owner")).select { it.size * 10 })
        runCurrent()
        assertEquals(20, roles.state.value.data)
        advanceTimeBy(1)
        val refetching = launch { roles.refetch() }
        advanceTimeBy(100)
        runCurrent()
        refetching.join()
        assertEquals(10, roles.state.value.data)
    }

    @Test
    fun currentReadsTheCacheWhenNothingCollects() = runTest {
        val client = client()
        val roles = client.query(rolesRequest())
        client.setQueryData(QueryKey("role", "listRoles"), listOf("owner"))
        assertEquals(listOf("owner"), roles.current.data)
        assertNull(roles.state.value.data)
    }

    @Test
    fun updateQueryDataChangesWhatEveryObserverShows() = runTest {
        val client = client()
        client.setQueryData(QueryKey("role", "listRoles"), listOf("admin"))
        val roles = client.query(rolesRequest())
        backgroundScope.launch { roles.observe() }
        runCurrent()
        client.updateQueryData<List<String>>(QueryKey("role", "listRoles")) { it.orEmpty() + "guest" }
        runCurrent()
        assertEquals(listOf("admin", "guest"), roles.state.value.data)
        client.updateQueryData<List<String>>(QueryKey("role", "listRoles")) { null }
        runCurrent()
        assertEquals(listOf("admin", "guest"), roles.state.value.data)
        assertEquals(0, calls)
    }

    @Test
    fun anOptimisticUpdateRollsBackWhenTheWriteFails() = runTest {
        val client = client()
        val key = QueryKey("role", "listRoles")
        client.setQueryData(key, listOf("admin"))
        val create = client.mutation(
            MutationRequest<String, String> {
                delay(100)
                throw ApiException(409, "role.exists", "Exists")
            },
            invalidates = listOf(QueryKey("role")),
            onMutate = { name ->
                client.cancel(key)
                client.snapshot(key).also { client.updateQueryData<List<String>>(key) { it.orEmpty() + name } }
            },
            onError = { _, _, snapshot -> client.restore(snapshot) },
        )
        val sending = async { runCatching { create.perform("guest") } }
        runCurrent()
        assertEquals(listOf("admin", "guest"), client.getQueryData<List<String>>(key))
        assertEquals(MutationStatus.Pending, create.state.value.status)
        assertEquals("guest", create.state.value.input)
        advanceTimeBy(100)
        runCurrent()
        assertEquals("role.exists", (sending.await().exceptionOrNull() as ApiException).code)
        assertEquals(listOf("admin"), client.getQueryData<List<String>>(key))
        assertEquals(MutationStatus.Failure, create.state.value.status)
        create.reset()
        assertEquals(MutationStatus.Idle, create.state.value.status)
    }

    @Test
    fun aWriteHandsItsAnswerToOnSuccess() = runTest {
        val client = client()
        val answered = mutableListOf<String>()
        val create = client.mutation(MutationRequest<String, String> { "created $it" }, onSuccess = { output, _ -> answered += output })
        assertEquals("created guest", create.perform("guest"))
        assertEquals(listOf("created guest"), answered)
        assertEquals("created guest", create.state.value.data)
    }

    @Test
    fun pagesFlattenIntoItems() = runTest {
        val client = client()
        val pages = mapOf("" to RolePage(listOf("a", "b"), "2"), "2" to RolePage(listOf("c"), null))
        val roles = client.infiniteQuery(
            InfiniteQueryRequest(
                QueryKey("role", "listRoles", "infinite"),
                fetch = { cursor -> calls += 1; pages.getValue(cursor ?: "") },
                nextCursor = { it.nextCursor },
                items = { it.data },
            ),
        )
        backgroundScope.launch { roles.observe() }
        runCurrent()
        assertEquals(listOf("a", "b"), roles.state.value.items)
        assertTrue(roles.state.value.hasNextPage)
        roles.fetchNextPage()
        runCurrent()
        assertEquals(listOf("a", "b", "c"), roles.state.value.items)
        assertFalse(roles.state.value.hasNextPage)
        roles.fetchNextPage()
        assertEquals(2, calls)
        assertEquals(listOf(null, "2"), client.getQueryData<InfinitePages<RolePage>>(QueryKey("role", "listRoles", "infinite"))?.cursors)
    }

    @Test
    fun prefetchFillsTheCacheOnceAndJoinsAFetchInFlight() = runTest {
        val client = client()
        val first = launch { client.prefetch(rolesRequest()) }
        val second = launch { client.prefetch(rolesRequest()) }
        advanceTimeBy(100)
        runCurrent()
        first.join()
        second.join()
        client.prefetch(rolesRequest())
        assertEquals(1, calls)
        val roles = client.query(rolesRequest())
        backgroundScope.launch { roles.observe() }
        runCurrent()
        assertEquals(1, calls)
        assertEquals(listOf("admin", "member"), roles.state.value.data)
    }

    @Test
    fun theFetchSeesItsCancellationWhenTheLastObserverLeaves() = runTest {
        val client = client()
        var cancelled = false
        val roles = client.query(
            QueryRequest(QueryKey("role", "listRoles")) {
                try {
                    delay(1000)
                } catch (cancellation: CancellationException) {
                    cancelled = true
                    throw cancellation
                }
                emptyList<String>()
            },
        )
        val observing = backgroundScope.launch { roles.observe() }
        runCurrent()
        assertTrue(roles.state.value.isFetching)
        observing.cancel()
        runCurrent()
        assertTrue(cancelled)
        val cached = client.getQueryState<List<String>>(QueryKey("role", "listRoles"))!!
        assertFalse(cached.isFetching)
        assertEquals(QueryStatus.Pending, cached.status)
        assertNull(cached.error)
    }

    @Test
    fun aSessionThatEndedIsReportedOnceAcrossReadsAndWrites() = runTest {
        var reported = 0
        val client = client(sessionExpired = { reported += 1 })
        val reads = List(3) { index ->
            client.query(QueryRequest<String>(QueryKey(listOf("read"), mapOf("index" to index))) { throw ApiException(401, QueryClient.SESSION_ENDED_CODE, "Expired") })
        }
        reads.forEach { query -> backgroundScope.launch { query.observe() } }
        val write = client.mutation(MutationRequest<String, String> { throw ApiException(401, QueryClient.SESSION_ENDED_CODE, "Expired") })
        write.mutate("x")
        runCurrent()
        assertEquals(1, reported)
        reads.forEach { assertEquals(QueryClient.SESSION_ENDED_CODE, (it.state.value.error as ApiException).code) }
        assertEquals(MutationStatus.Failure, write.state.value.status)
    }

    @Test
    fun aFailureThatIsNotTheRuntimesReadsAsANetworkFailure() = runTest {
        val client = client()
        val roles = client.query(QueryRequest<String>(QueryKey("role")) { throw IllegalStateException("broken") }, QueryOptions(retry = QueryRetry.Never))
        backgroundScope.launch { roles.observe() }
        runCurrent()
        assertIs<MoldaException.Network>(roles.state.value.error)
    }

    @Test
    fun everyCollectorOfAManualSourceHearsTheEvent() = runTest {
        val lifecycle = ManualAppLifecycle()
        val first = async { lifecycle.foregrounds.first() }
        val second = async { lifecycle.foregrounds.first() }
        runCurrent()
        lifecycle.enteredForeground()
        assertEquals(Unit, first.await())
        assertEquals(Unit, second.await())
    }
}
