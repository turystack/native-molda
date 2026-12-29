package com.turystack.molda.runtime

import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlin.time.Duration
import kotlin.time.TimeSource

/** How a logged call ended: an answer of any status, no answer, or a cancellation. */
public enum class HttpLogOutcome { Response, NetworkFailure, Cancelled }

/**
 * One call as [LoggingMiddleware] reports it, with nothing a log should not hold: the path is the template, the query
 * string is never read, and headers and bodies are present only when asked for, sensitive values and query values
 * replaced by [LogRedaction.MASK]. Swift's `HTTPLogRecord` has the same fields.
 */
public data class HttpLogRecord(
    val method: String,
    /** [HttpRequest.pathTemplate], else the path through [LogRedaction.redactText]; never the request's query. */
    val path: String,
    /** Null when no answer came. */
    val status: Int?,
    val outcome: HttpLogOutcome,
    val duration: Duration,
    /** `x-request-id` of the request, else of the answer. */
    val requestId: String?,
    /** Lowercase names; empty unless `includeHeaders`. */
    val requestHeaders: Map<String, String>,
    val responseHeaders: Map<String, String>,
    /** A JSON body written back redacted, `[<n> bytes]` for any other; null when empty or without `includeBodies`. */
    val requestBody: String?,
    val responseBody: String?,
) {
    /** `GET /pets/{petId} 200 12 ms request-id=…`: the record as one log line. */
    val line: String
        get() {
            val ending = when (outcome) {
                HttpLogOutcome.Response -> status.toString()
                HttpLogOutcome.NetworkFailure -> "network-failure"
                HttpLogOutcome.Cancelled -> "cancelled"
            }
            val identifier = requestId?.let { " request-id=$it" } ?: ""
            return "$method $path $ending ${duration.inWholeMilliseconds} ms$identifier"
        }
}

/**
 * The rules [LoggingMiddleware] masks by, shared with Swift's `LogRedaction` (`conformance/logging.json`): a key is
 * sensitive when, lowercased and without `-` and `_`, it is one of a few names or contains a word that marks a
 * secret (`code` and `state` too, on the request's side); every other text goes through [redactText], which masks
 * query values where they stand.
 */
public object LogRedaction {
    /** Which part of a call a key or a value belongs to: what the app sent, or what came back. */
    public enum class Side { Request, Response }

    /** What a masked value reads. */
    public const val MASK: String = "[REDACTED]"

    private val names = setOf("authorization", "proxyauthorization", "cookie", "setcookie", "apikey", "xapikey", "otp", "pin", "cvv", "cvc")
    private val words = listOf("token", "secret", "password", "passwd", "passcode", "credential", "verifier", "assertion")

    /** OAuth's single-use authorization code and its state: secrets in a request, while in an answer `code` is the catalogue code. */
    private val requestNames = setOf("code", "state")

    // The same pattern as Swift's, with Unicode whitespace as Swift's `\s` reads it.
    private val queryString = unicodeRegex("""\?[^\s#"'<>]*""")

    private fun unicodeRegex(pattern: String): Regex = java.util.regex.Pattern.compile(pattern, java.util.regex.Pattern.UNICODE_CHARACTER_CLASS).toRegex()

    /** A key as the rules read it: lowercase, without `-` and `_`. */
    public fun normalized(key: String): String = key.lowercase().replace("-", "").replace("_", "")

    /** Whether the value under [key], on [side], is masked; [extra] are the app's own keys, read the same way. */
    public fun isSensitive(key: String, side: Side, extra: Set<String> = emptySet()): Boolean {
        val normalized = normalized(key)
        return normalized in names || words.any { it in normalized } ||
            (side == Side.Request && normalized in requestNames) ||
            extra.any { normalized(it) == normalized }
    }

    /**
     * [text] with every query value masked (`?code=[REDACTED]&state=[REDACTED]`). The same pattern as Swift's
     * `redact(text:)`.
     */
    public fun redactText(text: String): String =
        queryString.replace(text) { match ->
            "?" + match.value.drop(1).split("&").joinToString("&") { pair ->
                val equals = pair.indexOf('=')
                if (equals < 0 || equals == pair.length - 1) pair else pair.substring(0, equals) + "=" + MASK
            }
        }

    /** [element] with every sensitive key's value (on [side]) replaced by [MASK] and every other string written through [redactText], at any depth. */
    public fun redact(element: JsonElement, side: Side, extra: Set<String> = emptySet()): JsonElement =
        when (element) {
            is JsonObject -> JsonObject(
                element.mapValues { (key, value) -> if (isSensitive(key, side, extra)) JsonPrimitive(MASK) else redact(value, side, extra) },
            )
            is JsonArray -> JsonArray(element.map { redact(it, side, extra) })
            is JsonPrimitive -> if (element.isString) JsonPrimitive(redactText(element.content)) else element
        }
}

/**
 * Hands [log] one [HttpLogRecord] per call (placed before [RetryMiddleware]: one per call; after it: one per attempt),
 * once the answer or the failure is known, and passes both on unchanged. Headers ([includeHeaders]) and bodies
 * ([includeBodies]) are off by default; when on, every sensitive value is masked ([LogRedaction]), [redactedKeys]
 * included. The duration is read from [timeSource] (monotonic).
 *
 * ```kotlin
 * LoggingMiddleware { record -> Log.i("api", record.line) }
 * ```
 */
public class LoggingMiddleware(
    private val includeHeaders: Boolean = false,
    private val includeBodies: Boolean = false,
    private val redactedKeys: Set<String> = emptySet(),
    private val timeSource: TimeSource = TimeSource.Monotonic,
    private val log: (HttpLogRecord) -> Unit,
) : Middleware {
    override suspend fun intercept(request: HttpRequest, next: suspend (HttpRequest) -> HttpResponse): HttpResponse {
        val started = timeSource.markNow()
        val response = try {
            next(request)
        } catch (cancellation: CancellationException) {
            log(record(request, null, HttpLogOutcome.Cancelled, started.elapsedNow()))
            throw cancellation
        } catch (failure: Throwable) {
            log(record(request, null, HttpLogOutcome.NetworkFailure, started.elapsedNow()))
            throw failure
        }
        log(record(request, response, HttpLogOutcome.Response, started.elapsedNow()))
        return response
    }

    private fun record(request: HttpRequest, response: HttpResponse?, outcome: HttpLogOutcome, duration: Duration): HttpLogRecord =
        HttpLogRecord(
            method = request.method.value,
            path = request.pathTemplate ?: LogRedaction.redactText(request.path),
            status = response?.status,
            outcome = outcome,
            duration = duration,
            requestId = request.header(REQUEST_ID) ?: response?.header(REQUEST_ID),
            requestHeaders = if (includeHeaders) headers(withContentType(request), LogRedaction.Side.Request) else emptyMap(),
            responseHeaders = if (includeHeaders && response != null) headers(response.headers, LogRedaction.Side.Response) else emptyMap(),
            requestBody = if (includeBodies) request.body?.let(::requestBody) else null,
            responseBody = if (includeBodies && response != null) body(response.body, response.header("content-type"), LogRedaction.Side.Response) else null,
        )

    /** The request's headers and, unless one is already set in any case, its body's content type, as Swift's request carries it. */
    private fun withContentType(request: HttpRequest): Map<String, String> {
        val body = request.body ?: return request.headers
        return if (request.header("content-type") != null) request.headers else request.headers + ("content-type" to body.contentType)
    }

    private fun headers(headers: Map<String, String>, side: LogRedaction.Side): Map<String, String> =
        headers.entries.associate { (name, value) ->
            val sensitive = LogRedaction.isSensitive(name, side, redactedKeys)
            name.lowercase() to if (sensitive) LogRedaction.MASK else LogRedaction.redactText(value)
        }

    private fun requestBody(body: HttpBody): String? =
        when (body) {
            is HttpBody.Json -> LogRedaction.redact(body.element, LogRedaction.Side.Request, redactedKeys).toString()
            is HttpBody.Bytes -> body(body.bytes(), body.contentType, LogRedaction.Side.Request)
        }

    private fun body(bytes: ByteArray, contentType: String?, side: LogRedaction.Side): String? {
        if (bytes.isEmpty()) return null
        if (contentType?.lowercase()?.contains("json") == true) {
            val element = runCatching { Json.parseToJsonElement(bytes.decodeToString()) }.getOrNull()
            if (element != null) return LogRedaction.redact(element, side, redactedKeys).toString()
        }
        return "[${bytes.size} bytes]"
    }

    private companion object {
        const val REQUEST_ID = "x-request-id"
    }
}
