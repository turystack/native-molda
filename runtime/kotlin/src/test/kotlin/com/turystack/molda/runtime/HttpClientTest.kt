package com.turystack.molda.runtime

import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockRequestHandleScope
import io.ktor.client.engine.mock.respond
import io.ktor.client.request.HttpRequestData
import io.ktor.client.request.HttpResponseData
import io.ktor.http.HttpStatusCode
import io.ktor.http.content.OutgoingContent
import io.ktor.http.headersOf
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.datetime.Instant
import kotlinx.serialization.SerialName
import kotlinx.serialization.EncodeDefault
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.nullable
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.add
import java.io.IOException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertSame
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.seconds

@Serializable
// As generated: an absent optional writes no key.
data class Profile(@SerialName("display_name") val displayName: String, @EncodeDefault(EncodeDefault.Mode.NEVER) val nickname: String? = null)

// MockEngine answers on Ktor's own dispatcher, in real time: under runTest's virtual clock the 10 s timeout would pass
// before it answers, so those tests run in runBlocking; the ones with a lambda transport keep runTest.
@OptIn(ExperimentalCoroutinesApi::class)
class HttpClientTest {
    private val recorded = ArrayList<HttpRequestData>()

    private fun client(
        validateRequests: Boolean = false,
        handler: suspend MockRequestHandleScope.(HttpRequestData) -> HttpResponseData,
    ): HttpClient {
        val engine = MockEngine { request ->
            recorded.add(request)
            handler(request)
        }
        return HttpClient(ClientConfiguration(baseUrl = "https://api.tury.dev", transport = KtorHttpTransport(engine), validateRequests = validateRequests))
    }

    private val get = HttpRequest(HttpMethod.Get, "/api/v1/profile")

    @Test
    fun aSuccessDecodesIgnoringUnknownKeys() = runBlocking<Unit> {
        val client = client { respond("""{"display_name":"Ana","added_later":true}""", HttpStatusCode.OK) }
        assertEquals(Profile("Ana"), client.send(get, Profile.serializer(), setOf(200)))
    }

    @Test
    fun theRequestReachesTheEngineAsBuilt() = runBlocking<Unit> {
        val client = client { respond("", HttpStatusCode.NoContent) }
        val request = HttpRequest(
            HttpMethod.Patch,
            "/api/v1/pets/${UrlEncoding.pathSegment("a b")}",
            query = buildQuery { add("ids", listOf("x", "y")); add("owner", null) },
            headers = mapOf("x-trace" to "7"),
            body = HttpBody.json(Profile.serializer(), Profile("Ana")),
        )
        client.send(request, setOf(204))
        val sent = recorded.single()
        assertEquals("PATCH", sent.method.value)
        assertEquals("https://api.tury.dev/api/v1/pets/a%20b?ids=x&ids=y&owner=null", sent.url.toString())
        assertEquals("7", sent.headers["x-trace"])
        assertEquals("application/json", sent.body.contentType.toString())
        assertEquals("""{"display_name":"Ana"}""", (sent.body as OutgoingContent.ByteArrayContent).bytes().decodeToString())
    }

    @Test
    fun emptyAnswersAreUnit() = runBlocking<Unit> {
        for (status in listOf(HttpStatusCode.NoContent, HttpStatusCode.ResetContent, HttpStatusCode.OK, HttpStatusCode.Created)) {
            val client = client { respond("", status) }
            assertEquals(Unit, client.send(get, Unit.serializer(), setOf(status.value)))
            client.send(get, setOf(status.value))
        }
        val notModified = client { respond("", HttpStatusCode.NotModified) }
        assertEquals(Unit, notModified.send(get, Unit.serializer(), setOf(200, 304)))
        assertNull(notModified.send(get, Profile.serializer().nullable, setOf(200, 304)))
    }

    @Test
    fun aUnitOperationIgnoresABody() = runBlocking<Unit> {
        val client = client { respond("""{"ok":true}""", HttpStatusCode.OK) }
        assertEquals(Unit, client.send(get, Unit.serializer(), setOf(200)))
    }

    @Test
    fun aStatusOutsideSuccessThatIsNot2xxIsAnApiException() = runBlocking<Unit> {
        val client = client { respond("", HttpStatusCode.NotModified) }
        val failure = assertFailsWith<ApiException> { client.send(get, Profile.serializer(), setOf(200)) }
        assertEquals(304, failure.status)
        assertTrue(failure.isUnexpected)
    }

    @Test
    fun anErrorBodyBecomesAnApiException() = runBlocking<Unit> {
        val body = """
            {"status_code":422,"code":"pet.sold","message":"The pet is sold",
             "errors":[{"path":"address.city","code":"too_small","message":"Too short"}],
             "resource_id":"42","resource_ids":["1","2"]}
        """.trimIndent()
        val client = client { respond(body, HttpStatusCode.UnprocessableEntity) }
        val failure = assertFailsWith<ApiException> { client.send(get, Profile.serializer(), setOf(200)) }
        assertEquals(422, failure.status)
        assertEquals("pet.sold", failure.code)
        assertEquals("The pet is sold", failure.message)
        assertEquals(listOf(FieldError("address.city", "too_small", "Too short")), failure.fieldErrors)
        assertEquals(
            mapOf("resource_id" to JsonPrimitive("42"), "resource_ids" to buildJsonArray { add("1"); add("2") }),
            failure.metadata,
        )
        assertNull(failure.retryAfter)
        assertFalse(failure.isUnexpected)
        assertIs<MoldaException>(failure)
    }

    @Test
    fun aBodyThatIsNotTheErrorObjectStillGivesAnApiException() = runBlocking<Unit> {
        val client = client { respond("<html>Bad gateway</html>", HttpStatusCode.BadGateway) }
        val failure = assertFailsWith<ApiException> { client.send(get, Profile.serializer(), setOf(200)) }
        assertEquals(502, failure.status)
        assertNull(failure.code)
        assertEquals("HTTP 502", failure.message)
        assertTrue(failure.isUnexpected)
    }

    @Test
    fun retryAfterReadsSecondsAndHttpDates() = runBlocking<Unit> {
        val seconds = client { respond("""{"status_code":429,"code":"rate_limit.exceeded","message":"Slow down"}""", HttpStatusCode.TooManyRequests, headersOf("Retry-After", "120")) }
        assertEquals(120.seconds, assertFailsWith<ApiException> { seconds.send(get, Profile.serializer(), setOf(200)) }.retryAfter)

        val now = Instant.parse("2026-11-22T10:00:00Z")
        val response = HttpResponse(503, mapOf("retry-after" to "Sun, 22 Nov 2026 10:00:30 GMT"))
        assertEquals(30.seconds, ErrorBody.exception(response, now).retryAfter)
        assertEquals(30.seconds, RetryAfter.parse("Sun, 22 Nov 2026 10:00:30 GMT", now))
        assertEquals(kotlin.time.Duration.ZERO, RetryAfter.parse("Sun, 22 Nov 2026 09:00:00 GMT", now))
        assertEquals(0.seconds, RetryAfter.parse(" 0 ", now))
        assertNull(RetryAfter.parse("soon", now))
        assertNull(RetryAfter.parse("-5", now))
    }

    @Test
    fun noAnswerIsANetworkFailure() = runBlocking<Unit> {
        val client = client { throw IOException("connection reset") }
        val failure = assertFailsWith<MoldaException.Network> { client.send(get, Profile.serializer(), setOf(200)) }
        assertIs<IOException>(failure.cause)
        assertTrue(failure.isUnexpected)
    }

    @Test
    fun aBodyTheTypeCannotReadIsADecodingFailure() = runBlocking<Unit> {
        val wrongType = client { respond("""{"display_name":42}""", HttpStatusCode.OK) }
        assertFailsWith<MoldaException.Decoding> { wrongType.send(get, Profile.serializer(), setOf(200)) }
        val notJson = client { respond("not json", HttpStatusCode.OK) }
        assertFailsWith<MoldaException.Decoding> { notJson.send(get, Profile.serializer(), setOf(200)) }
        val empty = client { respond("", HttpStatusCode.OK) }
        assertFailsWith<MoldaException.Decoding> { empty.send(get, Profile.serializer(), setOf(200)) }
    }

    @Test
    fun anAttemptLongerThanTheTimeoutIsANetworkFailure() = runTest {
        val client = HttpClient(
            ClientConfiguration(baseUrl = "https://api.tury.dev", transport = { delay(11.seconds); HttpResponse(200) }),
        )
        val failure = assertFailsWith<MoldaException.Network> { client.send(get, setOf(200)) }
        assertIs<RequestTimeoutException>(failure.cause)
    }

    @Test
    fun aCallsOwnTimeoutReplacesTheConfigurationsForEachAttempt() = runTest {
        val seen = ArrayList<kotlin.time.Duration?>()
        var attempts = 0
        val client = HttpClient(
            ClientConfiguration(
                baseUrl = "https://api.tury.dev",
                transport = { request ->
                    seen += request.timeout
                    attempts += 1
                    // The first attempt outlasts the configuration's 10 s but not the call's 30 s; the retry answers fast.
                    if (attempts == 1) delay(15.seconds) else delay(25.seconds)
                    HttpResponse(if (attempts == 1) 503 else 200)
                },
                middlewares = listOf(RetryMiddleware()),
            ),
        )

        client.send(get.copy(timeout = 30.seconds), setOf(200))

        assertEquals(listOf<kotlin.time.Duration?>(30.seconds, 30.seconds), seen, "every attempt carries the call's timeout to the transport")
        val failure = assertFailsWith<MoldaException.Network> { client.send(get, setOf(200)) }
        assertIs<RequestTimeoutException>(failure.cause)
        assertEquals(10.seconds, seen.last(), "a call without one carries the configuration's")
    }

    @Test
    fun aCallsOwnTimeoutCanBeShorterThanTheConfigurations() = runTest {
        val client = HttpClient(
            ClientConfiguration(baseUrl = "https://api.tury.dev", transport = { delay(2.seconds); HttpResponse(200) }),
        )

        client.send(get, setOf(200))
        val failure = assertFailsWith<MoldaException.Network> { client.send(get.copy(timeout = 1.seconds), setOf(200)) }
        assertEquals("No answer within 1s", failure.cause?.message)
    }

    @Test
    fun aCancelledCallStaysCancelled() = runTest {
        val client = HttpClient(ClientConfiguration(baseUrl = "https://api.tury.dev", transport = { awaitCancellation() }))
        val call = async { client.send(get, Profile.serializer(), setOf(200)) }
        runCurrent()
        call.cancel()
        val failure = runCatching { call.await() }.exceptionOrNull()
        assertIs<CancellationException>(failure)
        assertFalse(failure is MoldaException)
    }

    @Test
    fun aCancellationThrownByTheTransportIsRethrownAsItIs() = runTest {
        // Compared by message: the coroutine machinery may hand back a copy of the exception with its own stack trace.
        val client = HttpClient(ClientConfiguration(baseUrl = "https://api.tury.dev", transport = { throw CancellationException("engine closed") }))
        assertEquals("engine closed", assertFailsWith<CancellationException> { client.send(get, setOf(200)) }.message)
    }

    @Test
    fun validateChecksABodyOnlyWhenAsked() = runBlocking<Unit> {
        val broken = Address(city = "R", zipCode = null)
        val strict = client(validateRequests = true) { respond("", HttpStatusCode.NoContent) }
        val failure = assertFailsWith<ValidationException> { strict.validate(broken) }
        assertEquals(listOf("city"), failure.issues.single().path)
        val lenient = client(validateRequests = false) { respond("", HttpStatusCode.NoContent) }
        assertSame(broken, lenient.validate(broken))
    }

    @Test
    fun middlewaresRunInOrderAroundTheTransport() = runTest {
        val order = ArrayList<String>()
        fun step(name: String) = Middleware { request, next ->
            order.add("$name in")
            next(request.withHeader("x-steps", (request.header("x-steps")?.plus(",") ?: "") + name)).also { order.add("$name out") }
        }
        var steps: String? = null
        val client = HttpClient(
            ClientConfiguration(
                baseUrl = "https://api.tury.dev",
                transport = { request -> steps = request.header("x-steps"); order.add("transport ${request.url}"); HttpResponse(204) },
                middlewares = listOf(step("first"), step("second")),
            ),
        )
        client.send(get, setOf(204))
        assertEquals("first,second", steps)
        assertEquals(listOf("first in", "second in", "transport https://api.tury.dev/api/v1/profile", "second out", "first out"), order)
    }
}
