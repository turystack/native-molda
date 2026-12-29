package com.turystack.molda.runtime

import kotlin.time.Duration

/**
 * Every failure a generated client throws, so one `when` covers them: [ApiException] (the server answered with an
 * error), [Network] (no answer), [Decoding] (an answer the types cannot read), [ValidationException] (a request that
 * broke its schema before it left). Swift's `MoldaError` has the same cases; its `.cancelled` is Kotlin's own
 * [kotlinx.coroutines.CancellationException], which the client always rethrows as it is.
 */
public sealed class MoldaException(message: String, cause: Throwable? = null) : Exception(message, cause) {
    /**
     * True when the app has no screen for it, the one to report: anything but a 4xx. A 4xx is an answer the app
     * expects (a catalogue code, a field error); a [ValidationException] is the same thing found before sending.
     */
    public open val isUnexpected: Boolean get() = true

    /** The request never got an answer: no connection, a timeout, a reset. */
    public class Network(cause: Throwable) : MoldaException("Network failure: ${cause.message ?: cause::class.simpleName}", cause)

    /** The answer came but its body does not read as the documented type. */
    public class Decoding(cause: Throwable) : MoldaException("Decoding failure: ${cause.message ?: cause::class.simpleName}", cause)
}

/**
 * The server answered with an error status, read from Turystack's error body
 * (`{ status_code, code, message, errors?: [{ path, code, message }], ...metadata }`).
 */
public class ApiException(
    /** The HTTP status of the answer. */
    public val status: Int,
    /** The catalogue code (`pet.sold`, `validation.invalid_payload`), when the body has one. */
    public val code: String?,
    /** The server's message; the status line when the body has none. */
    override val message: String,
    /** The body's `errors`, one per field the server rejected. */
    public val fieldErrors: List<FieldError> = emptyList(),
    /** Every other key of the body (`resource_id`, `retry_after`), raw. */
    public val metadata: Map<String, JsonValue> = emptyMap(),
    /** How long the server asks to wait (`Retry-After`, in seconds or as an HTTP date), when it says. */
    public val retryAfter: Duration? = null,
) : MoldaException(message) {
    override val isUnexpected: Boolean get() = status !in 400..499

    override fun toString(): String = "ApiException(status=$status, code=$code, message=$message)"
}

/** One field the server rejected: its [path] (`address.city`), its issue [code] and [message]. */
public data class FieldError(val path: String, val code: String, val message: String)

/** A value that broke its schema: every issue, with its path and Zod code. Thrown by [Validation.parse]. */
public class ValidationException(public val issues: List<ValidationIssue>) :
    MoldaException("Validation failed: ${issues.joinToString { "${it.path.joinToString(".")} ${it.code}" }}") {
    override val isUnexpected: Boolean get() = false
}
