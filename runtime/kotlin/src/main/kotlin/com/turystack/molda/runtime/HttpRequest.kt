package com.turystack.molda.runtime

import kotlinx.serialization.SerializationStrategy
import kotlinx.serialization.json.Json
import kotlin.time.Duration

/** The methods an operation can have. GET, PUT and DELETE are idempotent: sending them twice changes nothing more. */
public enum class HttpMethod(
    /** As on the request line. */
    public val value: String,
    /** True when a retry is safe by the method alone. */
    public val isIdempotent: Boolean,
) {
    Get("GET", true),
    Post("POST", false),
    Put("PUT", true),
    Patch("PATCH", false),
    Delete("DELETE", true),
}

/**
 * One `name=value` of the query string. A null [value] is sent as the text `null` (the server reads it as a null
 * filter); a parameter that is absent has no item at all. A list is one item per element, its name repeated.
 */
public data class QueryItem(val name: String, val value: String?)

/** A request body: JSON, or bytes with their content type (a form, a file). */
public sealed interface HttpBody {
    /** The content type sent with it. */
    public val contentType: String

    /** The bytes on the wire. */
    public fun bytes(): ByteArray

    /** A JSON body, kept as a tree so a middleware can read it. */
    public data class Json(val element: JsonValue) : HttpBody {
        override val contentType: String get() = "application/json"

        override fun bytes(): ByteArray = MoldaJson.encodeToString(JsonValue.serializer(), element).encodeToByteArray()
    }

    /** Bytes as they are. */
    public class Bytes(private val content: ByteArray, override val contentType: String) : HttpBody {
        override fun bytes(): ByteArray = content.copyOf()

        override fun equals(other: Any?): Boolean = other is Bytes && other.contentType == contentType && other.content.contentEquals(content)

        override fun hashCode(): Int = 31 * contentType.hashCode() + content.contentHashCode()

        override fun toString(): String = "Bytes(${content.size} bytes, $contentType)"
    }

    public companion object {
        /** A generated body as JSON, written with [json] ([MoldaJson] unless the configuration says otherwise). */
        public fun <T> json(serializer: SerializationStrategy<T>, value: T, json: kotlinx.serialization.json.Json = MoldaJson): HttpBody =
            Json(json.encodeToJsonElement(serializer, value))
    }
}

/**
 * One call as the middlewares and the transport see it. Generated code fills [path] (its parameters encoded with
 * [UrlEncoding.pathSegment]) and [query]; the client sets [baseUrl]. Header names are kept in lowercase, the way
 * HTTP/2 sends them: read and write them through [header] and [withHeader].
 */
public data class HttpRequest(
    val method: HttpMethod,
    /** The path with its parameters filled: `/api/v1/pets/42`. */
    val path: String,
    val query: List<QueryItem> = emptyList(),
    val headers: Map<String, String> = emptyMap(),
    val body: HttpBody? = null,
    /**
     * True when sending it twice is safe, so [RetryMiddleware] may retry it: the method's own rule, or true for a
     * POST or PATCH the document marks idempotent (an idempotency key).
     */
    val isIdempotent: Boolean = method.isIdempotent,
    /** The server's base URL, from [ClientConfiguration.baseUrl]. */
    val baseUrl: String = "",
    /**
     * Told how far the body has gone up and the answer has come down, when the transport can tell ([KtorHttpTransport]
     * does). Generated operations that send or answer a file take it as `progress`.
     */
    val progress: TransferProgressHandler? = null,
    /**
     * How long each attempt of this call may take, the whole transfer included, in place of
     * [ClientConfiguration.timeout]; null keeps the configuration's. Generated operations that send or answer a file
     * take it as `timeout`. A custom transport reads it here.
     */
    val timeout: Duration? = null,
    /**
     * The path as the document writes it, its parameters unfilled (`/api/v1/pets/{petId}`): what [LoggingMiddleware]
     * shows, so a parameter's value never reaches a log. Generated calls set it whenever the path has parameters.
     */
    val pathTemplate: String? = null,
) {
    /** The full URL: base, path and encoded query. */
    val url: String get() = baseUrl.trimEnd('/') + path + UrlEncoding.queryString(query).let { if (it.isEmpty()) "" else "?$it" }

    /** The header named [name], whatever its case. */
    public fun header(name: String): String? = headers[name.lowercase()] ?: headers.entries.firstOrNull { it.key.equals(name, ignoreCase = true) }?.value

    /** This request with [name] set to [value], replacing it in any case. */
    public fun withHeader(name: String, value: String): HttpRequest =
        copy(headers = headers.filterKeys { !it.equals(name, ignoreCase = true) } + (name.lowercase() to value))

    public companion object {
        /** The header a write sends so the server applies it once however many times it arrives. */
        public const val IDEMPOTENCY_KEY_HEADER: String = "idempotency-key"

        /**
         * A new key for `Idempotency-Key`: a random UUID in lowercase. A generated call whose operation declares the
         * header makes one when the caller gives none, once per call, so every retry of the call repeats it.
         */
        public fun newIdempotencyKey(): String = java.util.UUID.randomUUID().toString()
    }
}

/** What the server answered: the status, the headers (lowercase names; repeated ones joined by `, `) and the body. */
public class HttpResponse(
    public val status: Int,
    public val headers: Map<String, String> = emptyMap(),
    public val body: ByteArray = ByteArray(0),
) {
    /** The header named [name], whatever its case. */
    public fun header(name: String): String? = headers[name.lowercase()] ?: headers.entries.firstOrNull { it.key.equals(name, ignoreCase = true) }?.value

    /** True for a 2xx. */
    public val isSuccessful: Boolean get() = status in 200..299

    override fun toString(): String = "HttpResponse(status=$status, ${body.size} bytes)"
}

/**
 * What sends a request and returns the answer, whatever its status: only a request that got no answer throws. The
 * default is [KtorHttpTransport]; a test passes a lambda.
 */
public fun interface HttpTransport {
    public suspend fun send(request: HttpRequest): HttpResponse
}

/**
 * A step around every call, in the order of [ClientConfiguration.middlewares]: the first sees the request first and
 * the answer last. It may change the request, answer without calling [next], or call [next] again (a retry). A
 * request that got no answer reaches it as [MoldaException.Network].
 */
public fun interface Middleware {
    public suspend fun intercept(request: HttpRequest, next: suspend (HttpRequest) -> HttpResponse): HttpResponse
}

/** How far a transfer has gone: the body going up, or the answer coming down. */
public data class TransferProgress(
    val direction: Direction,
    /** Bytes moved so far. */
    val completedBytes: Long,
    /** Bytes in all, when the other side said (`Content-Length`); null when it did not. */
    val totalBytes: Long?,
) {
    public enum class Direction { Upload, Download }

    /**
     * `completedBytes / totalBytes`, from 0 to 1 (never over: a compressed answer can read more bytes than its
     * `Content-Length`); null without a total.
     */
    public val fractionCompleted: Double?
        get() = totalBytes?.let { total -> if (total <= 0L) 1.0 else minOf(1.0, completedBytes.toDouble() / total) }
}

/** What a request tells of its progress. It may run on any thread: post to the main one to draw. */
public typealias TransferProgressHandler = (TransferProgress) -> Unit
