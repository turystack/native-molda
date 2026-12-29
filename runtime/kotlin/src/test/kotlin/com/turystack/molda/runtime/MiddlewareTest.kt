package com.turystack.molda.runtime

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeout
import kotlinx.datetime.Clock
import kotlinx.datetime.Instant
import kotlinx.serialization.builtins.serializer
import java.io.IOException
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.seconds

@OptIn(ExperimentalCoroutinesApi::class)
class MiddlewareTest {
    private val get = HttpRequest(HttpMethod.Get, "/api/v1/pets")

    private fun client(transport: HttpTransport, vararg middlewares: Middleware): HttpClient =
        HttpClient(ClientConfiguration(baseUrl = "https://api.tury.dev", transport = transport, middlewares = middlewares.toList()))

    // A transport that answers each attempt from a script and records every request it got.
    private class ScriptedTransport(private vararg val answers: suspend (HttpRequest) -> HttpResponse) : HttpTransport {
        val requests = ArrayList<HttpRequest>()

        override suspend fun send(request: HttpRequest): HttpResponse {
            requests.add(request)
            return answers[minOf(requests.lastIndex, answers.lastIndex)](request)
        }
    }

    private fun status(code: Int, headers: Map<String, String> = emptyMap()): suspend (HttpRequest) -> HttpResponse = { HttpResponse(code, headers) }

    // LocaleMiddleware

    @Test
    fun localeSendsAcceptLanguageUnlessTheRequestHasOne() = runTest {
        val transport = ScriptedTransport(status(204))
        val client = client(transport, LocaleMiddleware { "pt-BR" })
        client.send(get, setOf(204))
        client.send(get.withHeader("Accept-Language", "en"), setOf(204))
        assertEquals(listOf("pt-BR", "en"), transport.requests.map { it.header("accept-language") })
    }

    @Test
    fun aNullLocaleSendsNone() = runTest {
        val transport = ScriptedTransport(status(204))
        client(transport, LocaleMiddleware { null }).send(get, setOf(204))
        assertNull(transport.requests.single().header("accept-language"))
    }

    // RequestIdMiddleware

    @Test
    fun requestIdGivesEveryRequestOneAndKeepsItAcrossARetry() = runTest {
        val counter = AtomicInteger()
        val transport = ScriptedTransport(status(503), status(204))
        val client = client(transport, RequestIdMiddleware { "id-${counter.incrementAndGet()}" }, RetryMiddleware())
        client.send(get, setOf(204))
        client.send(get.withHeader("X-Request-Id", "mine"), setOf(204))
        assertEquals(listOf("id-1", "id-1", "mine"), transport.requests.map { it.header("x-request-id") })
    }

    @Test
    fun requestIdIsAUuidByDefault() = runTest {
        val transport = ScriptedTransport(status(204))
        client(transport, RequestIdMiddleware()).send(get, setOf(204))
        assertTrue(StringFormat.Uuid.matches(transport.requests.single().header("x-request-id")!!))
    }

    // RetryMiddleware

    @Test
    fun aGetIsRetriedOnceAfterA5xx() = runTest {
        val transport = ScriptedTransport(status(503), status(200))
        client(transport, RetryMiddleware()).send(get, setOf(200))
        assertEquals(2, transport.requests.size)
        assertEquals(1000, currentTime)
    }

    @Test
    fun onlyOneRetry() = runTest {
        val transport = ScriptedTransport(status(500))
        val failure = assertFailsWith<ApiException> { client(transport, RetryMiddleware()).send(get, setOf(200)) }
        assertEquals(500, failure.status)
        assertEquals(2, transport.requests.size)
    }

    @Test
    fun aNetworkFailureIsRetriedOnce() = runTest {
        val transport = ScriptedTransport({ throw IOException("reset") }, status(204))
        client(transport, RetryMiddleware()).send(get, setOf(204))
        assertEquals(2, transport.requests.size)

        val alwaysDown = ScriptedTransport({ throw IOException("down") })
        assertFailsWith<MoldaException.Network> { client(alwaysDown, RetryMiddleware()).send(get, setOf(204)) }
        assertEquals(2, alwaysDown.requests.size)
    }

    @Test
    fun postAndPatchAreNeverRetriedUnlessMarkedIdempotent() = runTest {
        for (method in listOf(HttpMethod.Post, HttpMethod.Patch)) {
            val transport = ScriptedTransport(status(503), status(204))
            assertFailsWith<ApiException> { client(transport, RetryMiddleware()).send(HttpRequest(method, "/pets"), setOf(204)) }
            assertEquals(1, transport.requests.size, "$method")

            val marked = ScriptedTransport(status(503), status(204))
            client(marked, RetryMiddleware()).send(HttpRequest(method, "/pets", isIdempotent = true), setOf(204))
            assertEquals(2, marked.requests.size, "$method marked idempotent")
        }
        for (method in listOf(HttpMethod.Put, HttpMethod.Delete)) {
            val transport = ScriptedTransport(status(503), status(204))
            client(transport, RetryMiddleware()).send(HttpRequest(method, "/pets"), setOf(204))
            assertEquals(2, transport.requests.size, "$method")
        }
    }

    @Test
    fun a408Or429IsRetriedWithoutRetryAfterOrWhenItAsksFiveSecondsOrLess() = runTest {
        for (code in listOf(408, 429)) {
            val short = ScriptedTransport(status(code, mapOf("retry-after" to "2")), status(204))
            val start = currentTime
            client(short, RetryMiddleware()).send(get, setOf(204))
            assertEquals(2, short.requests.size)
            assertEquals(2_000, currentTime - start)

            val long = ScriptedTransport(status(code, mapOf("retry-after" to "6")), status(204))
            assertEquals(6.seconds, assertFailsWith<ApiException> { client(long, RetryMiddleware()).send(get, setOf(204)) }.retryAfter)
            assertEquals(1, long.requests.size)

            val unsaid = ScriptedTransport(status(code), status(204))
            val unsaidStart = currentTime
            client(unsaid, RetryMiddleware()).send(get, setOf(204))
            assertEquals(2, unsaid.requests.size)
            assertEquals(1_000, currentTime - unsaidStart)
        }
    }

    @Test
    fun a5xxAskingMoreThanFiveSecondsIsNotRetried() = runTest {
        val transport = ScriptedTransport(status(503, mapOf("retry-after" to "30")), status(204))
        assertFailsWith<ApiException> { client(transport, RetryMiddleware()).send(get, setOf(204)) }
        assertEquals(1, transport.requests.size)

        val dated = ScriptedTransport(status(503, mapOf("retry-after" to "Sun, 22 Nov 2026 10:00:04 GMT")), status(204))
        val clock = object : Clock { override fun now(): Instant = Instant.parse("2026-11-22T10:00:00Z") }
        client(dated, RetryMiddleware(clock = clock)).send(get, setOf(204))
        assertEquals(2, dated.requests.size)
    }

    @Test
    fun a4xxIsNeverRetried() = runTest {
        for (code in listOf(400, 401, 404, 409, 422)) {
            val transport = ScriptedTransport(status(code), status(204))
            assertFailsWith<ApiException> { client(transport, RetryMiddleware()).send(get, setOf(204)) }
            assertEquals(1, transport.requests.size, "$code")
        }
    }

    // BearerAuthMiddleware

    private class TokenStore(var current: String? = "old") {
        val refreshes = AtomicInteger()
    }

    private fun bearer(store: TokenStore, refreshDelayMillis: Long = 100, fails: Boolean = false) = BearerAuthMiddleware(
        token = { store.current },
        refresh = {
            store.refreshes.incrementAndGet()
            delay(refreshDelayMillis)
            if (fails) null else "new".also { store.current = it }
        },
    )

    // 401 for the old token, 200 for the new one.
    private val authorizing: suspend (HttpRequest) -> HttpResponse = { request ->
        if (request.header("authorization") == "Bearer new") HttpResponse(200, body = "\"ok\"".encodeToByteArray()) else HttpResponse(401)
    }

    @Test
    fun bearerSignsTheRequest() = runTest {
        val transport = ScriptedTransport(status(204))
        client(transport, bearer(TokenStore("abc"))).send(get, setOf(204))
        assertEquals("Bearer abc", transport.requests.single().header("authorization"))
    }

    @Test
    fun noTokenSendsTheRequestUnsigned() = runTest {
        val transport = ScriptedTransport(status(204))
        client(transport, bearer(TokenStore(null))).send(get, setOf(204))
        assertNull(transport.requests.single().header("authorization"))
    }

    @Test
    fun aRequestWithItsOwnAuthorizationPassesUntouched() = runTest {
        val store = TokenStore()
        val transport = ScriptedTransport(status(401))
        assertFailsWith<ApiException> { client(transport, bearer(store)).send(get.withHeader("Authorization", "Basic x"), setOf(204)) }
        assertEquals("Basic x", transport.requests.single().header("authorization"))
        assertEquals(0, store.refreshes.get())
    }

    @Test
    fun a401RefreshesOnceAndRetriesOnce() = runTest {
        val store = TokenStore()
        val transport = ScriptedTransport(authorizing)
        assertEquals("ok", client(transport, bearer(store)).send(get, String.serializer(), setOf(200)))
        assertEquals(1, store.refreshes.get())
        assertEquals(listOf("Bearer old", "Bearer new"), transport.requests.map { it.header("authorization") })
    }

    @Test
    fun aSecond401AfterTheRefreshIsNotRetriedAgain() = runTest {
        val store = TokenStore()
        val transport = ScriptedTransport(status(401))
        val failure = assertFailsWith<ApiException> { client(transport, bearer(store)).send(get, setOf(200)) }
        assertEquals(401, failure.status)
        assertEquals(2, transport.requests.size)
        assertEquals(1, store.refreshes.get())
    }

    @Test
    fun aRetryThatIs401AgainGivesBackTheOriginal401() = runTest {
        val transport = ScriptedTransport(
            { HttpResponse(401, body = """{"code":"auth.expired","message":"Expired"}""".encodeToByteArray()) },
            { HttpResponse(401, body = """{"code":"auth.revoked","message":"Revoked"}""".encodeToByteArray()) },
        )
        val failure = assertFailsWith<ApiException> { client(transport, bearer(TokenStore())).send(get, setOf(200)) }
        assertEquals("auth.expired", failure.code)
        assertEquals(2, transport.requests.size)
    }

    @Test
    fun aFailedRefreshSurfacesTheOriginal401() = runTest {
        val store = TokenStore()
        val transport = ScriptedTransport({ HttpResponse(401, body = """{"status_code":401,"code":"auth.expired","message":"Expired"}""".encodeToByteArray()) })
        val failure = assertFailsWith<ApiException> { client(transport, bearer(store, fails = true)).send(get, setOf(200)) }
        assertEquals(401, failure.status)
        assertEquals("auth.expired", failure.code)
        assertEquals(1, transport.requests.size)
        assertEquals(1, store.refreshes.get())
    }

    @Test
    fun aRefreshThatThrowsSurfacesTheOriginal401() = runTest {
        val transport = ScriptedTransport(status(401))
        val middleware = BearerAuthMiddleware(token = { "old" }, refresh = { throw IOException("auth server down") })
        assertEquals(401, assertFailsWith<ApiException> { client(transport, middleware).send(get, setOf(200)) }.status)
        assertEquals(1, transport.requests.size)
    }

    // Five requests that all get their 401 before any refresh finishes.
    private suspend fun TestScope.fiveConcurrent401s(store: TokenStore, middleware: BearerAuthMiddleware): List<Result<String>> {
        val arrived = AtomicInteger()
        val allArrived = CompletableDeferred<Unit>()
        val transport = HttpTransport { request ->
            if (request.header("authorization") == "Bearer old") {
                if (arrived.incrementAndGet() == 5) allArrived.complete(Unit)
                allArrived.await()
            }
            authorizing(request)
        }
        val client = client(transport, middleware)
        return List(5) { async { runCatching { client.send(get, String.serializer(), setOf(200)) } } }.awaitAll()
    }

    @Test
    fun fiveConcurrent401sRefreshExactlyOnce() = runTest {
        val store = TokenStore()
        val results = fiveConcurrent401s(store, bearer(store))
        assertEquals(1, store.refreshes.get())
        assertEquals(List(5) { "ok" }, results.map { it.getOrThrow() })
    }

    @Test
    fun fiveConcurrent401sShareOneFailedRefresh() = runTest {
        val store = TokenStore()
        val results = fiveConcurrent401s(store, bearer(store, fails = true))
        assertEquals(1, store.refreshes.get())
        assertEquals(List(5) { 401 }, results.map { (it.exceptionOrNull() as ApiException).status })
    }

    @Test
    fun fiveConcurrent401sOnRealThreadsRefreshExactlyOnce() = runBlocking(Dispatchers.Default) {
        val store = TokenStore()
        val arrived = AtomicInteger()
        val allArrived = CompletableDeferred<Unit>()
        val transport = HttpTransport { request ->
            if (request.header("authorization") == "Bearer old") {
                if (arrived.incrementAndGet() == 5) allArrived.complete(Unit)
                allArrived.await()
            }
            authorizing(request)
        }
        val client = client(transport, bearer(store, refreshDelayMillis = 50))
        val results = withTimeout(5.seconds) {
            List(5) { async { client.send(get, String.serializer(), setOf(200)) } }.awaitAll()
        }
        assertEquals(1, store.refreshes.get())
        assertEquals(List(5) { "ok" }, results)
    }

    @Test
    fun aLaterStale401AfterARefreshDoesNotRefreshAgain() = runTest {
        // The provider does not hand out the new token itself: the middleware remembers what replaced the stale one.
        val refreshes = AtomicInteger()
        val middleware = BearerAuthMiddleware(token = { "old" }, refresh = { refreshes.incrementAndGet(); "new" })
        val client = client(ScriptedTransport(authorizing), middleware)
        repeat(3) { client.send(get, String.serializer(), setOf(200)) }
        assertEquals(1, refreshes.get())
    }
}
