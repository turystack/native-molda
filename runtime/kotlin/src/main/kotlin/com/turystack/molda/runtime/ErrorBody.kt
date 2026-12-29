package com.turystack.molda.runtime

import io.ktor.http.fromHttpToGmtDate
import kotlinx.datetime.Clock
import kotlinx.datetime.Instant
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlin.time.Duration
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds

/**
 * Reads Turystack's error body into an [ApiException]: `code` and `message`, `errors` into field errors, every other
 * key into metadata (`status_code` too is left out: [ApiException.status] is the answer's own). A body that is not
 * that object still gives an exception, with `HTTP <status>` as its message. A field error's path is the dotted text
 * the server writes (an array path reads dotted too); one with no code is `custom`; an entry that is not an object is
 * skipped. Swift's `ApiError(response:)` reads the same.
 */
public object ErrorBody {
    private val knownKeys = setOf("status_code", "code", "message", "errors")

    /** The exception for an error [response], read at [now]. */
    public fun exception(response: HttpResponse, now: Instant = Clock.System.now()): ApiException {
        val retryAfter = response.header("retry-after")?.let { RetryAfter.parse(it, now) }
        val body = runCatching { MoldaJson.parseToJsonElement(response.body.decodeToString()) as? JsonObject }.getOrNull()
            ?: return ApiException(response.status, null, statusText(response.status), retryAfter = retryAfter)
        val fieldErrors = (body["errors"] as? JsonArray).orEmpty().mapNotNull { element ->
            val error = element as? JsonObject ?: return@mapNotNull null
            FieldError(error.path(), error.text("code") ?: IssueCode.CUSTOM, error.text("message").orEmpty())
        }
        return ApiException(
            status = response.status,
            code = body.text("code"),
            message = body.text("message") ?: statusText(response.status),
            fieldErrors = fieldErrors,
            metadata = body.filterKeys { it !in knownKeys },
            retryAfter = retryAfter,
        )
    }

    private fun JsonObject.text(key: String): String? = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content

    // `owner.email`, or `["pets", 0, "name"]` read as `pets.0.name`.
    private fun JsonObject.path(): String {
        val segments = this["path"] as? JsonArray ?: return text("path").orEmpty()
        return segments.joinToString(".") { (it as? JsonPrimitive)?.takeUnless { segment -> segment is JsonNull }?.content.orEmpty() }
    }

    private fun statusText(status: Int): String = "HTTP $status"
}

/** `Retry-After`, in both of its forms. */
public object RetryAfter {
    /**
     * How long [value] asks to wait from [now]: a count of seconds (`120`), or an HTTP date (a past one is zero).
     * Null when it is neither.
     */
    public fun parse(value: String, now: Instant = Clock.System.now()): Duration? {
        val text = value.trim()
        text.toLongOrNull()?.let { return if (it >= 0) it.seconds else null }
        val date = runCatching { text.fromHttpToGmtDate() }.getOrNull() ?: return null
        val wait = (date.timestamp - now.toEpochMilliseconds()).milliseconds
        return if (wait.isNegative()) Duration.ZERO else wait
    }
}
