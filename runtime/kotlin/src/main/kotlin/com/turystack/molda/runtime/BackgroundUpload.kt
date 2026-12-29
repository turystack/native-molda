package com.turystack.molda.runtime

import kotlinx.datetime.Instant
import kotlinx.serialization.Serializable
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds

/**
 * Where one file's bytes go: the backend's answer to its `sign-upload` call, a URL that grants one upload for a while.
 * [expiresAt], when the backend says, lets the uploader sign again before it starts rather than spend an attempt on a
 * refusal (ARCHITECTURE.md, "Background upload").
 */
@Serializable
public data class SignedUpload(
    val url: String,
    val method: String = "PUT",
    /** Headers the signature covers (`Content-Type`, a checksum…), sent as they are. */
    val headers: Map<String, String> = emptyMap(),
    val expiresAt: Instant? = null,
)

/** Asks the backend for a fresh signature for the file [id] (its `sign-upload` call again). */
public fun interface UploadSigner {
    public suspend fun sign(id: String): SignedUpload
}

/** How one attempt ended. */
public sealed interface UploadAttemptOutcome {
    /** Storage answered: its status, the start of its body (an expired signature says so there), and `Retry-After`. */
    public data class Response(val status: Int, val body: String = "", val retryAfter: Duration? = null) : UploadAttemptOutcome

    /** No answer: offline, timed out, the connection dropped. */
    public data object NoAnswer : UploadAttemptOutcome

    /** The app cancelled it. */
    public data object Cancelled : UploadAttemptOutcome
}

/** Why an upload stopped. */
public sealed interface UploadFailure {
    /** No answer, on the last attempt. */
    public data object Network : UploadFailure

    /** A 5xx (or 408, 429) on the last attempt. */
    public data class Server(val status: Int) : UploadFailure

    /** Storage refused the file itself (a 413 too large, a 404): no attempt changes the answer. */
    public data class Rejected(val status: Int) : UploadFailure

    /** Storage refused a fresh signature, or every re-sign was spent. */
    public data class Forbidden(val status: Int) : UploadFailure

    /** The `sign` call threw. */
    public data class Signing(val message: String) : UploadFailure

    /** The file is not there. */
    public data object FileMissing : UploadFailure
}

/** What follows the end of an attempt. */
public sealed interface UploadDecision {
    public data object Succeeded : UploadDecision

    /** Ask for a fresh signature, then send again at once. */
    public data object Resign : UploadDecision

    /** Send again after the wait. */
    public data class Retry(val after: Duration) : UploadDecision

    public data class Failed(val failure: UploadFailure) : UploadDecision

    public data object Cancelled : UploadDecision
}

/** One file's state, as the screen shows it (`UPL-4`): its progress while it goes up, and why it stopped. */
public sealed interface UploadState {
    public data object Queued : UploadState

    /** The bytes going up; a new attempt starts again from 0. */
    public data class Uploading(val progress: TransferProgress) : UploadState

    /** Asking the backend for a fresh signature. */
    public data object Resigning : UploadState

    /** Waiting to send again: [attempt] is the next attempt's number; [at] when it may start, when known. */
    public data class WaitingToRetry(val attempt: Int, val at: Instant?) : UploadState

    public data object Succeeded : UploadState

    public data class Failed(val failure: UploadFailure) : UploadState

    public data object Cancelled : UploadState
}

/** The rules every upload follows, the same on both platforms (`conformance/upload.json`). */
public data class UploadPolicy(
    /** Attempts in all, the first included. */
    val maxAttempts: Int = 5,
    /** Fresh signatures in all. */
    val maxResigns: Int = 3,
    /** The first wait; each next one doubles. */
    val baseDelay: Duration = 1.seconds,
    /** No wait is longer, `Retry-After` included. */
    val maxDelay: Duration = 60.seconds,
    /** A signature expiring sooner than this is renewed before the attempt starts. */
    val expiryMargin: Duration = 30.seconds,
) {
    /**
     * What follows [outcome], the end of attempt number [attempt] (1 is the first), after [resigns] fresh signatures;
     * [freshSignature] when that attempt used one fetched right after a refusal.
     */
    public fun decide(outcome: UploadAttemptOutcome, attempt: Int, resigns: Int, freshSignature: Boolean): UploadDecision =
        when (outcome) {
            UploadAttemptOutcome.Cancelled -> UploadDecision.Cancelled
            UploadAttemptOutcome.NoAnswer ->
                if (attempt >= maxAttempts) UploadDecision.Failed(UploadFailure.Network) else UploadDecision.Retry(wait(attempt, null))
            is UploadAttemptOutcome.Response -> {
                val status = outcome.status
                when {
                    status in 200..299 -> UploadDecision.Succeeded
                    refusesSignature(status, outcome.body) ->
                        if (freshSignature || resigns >= maxResigns) UploadDecision.Failed(UploadFailure.Forbidden(status)) else UploadDecision.Resign
                    status == 408 || status == 429 || status in 500..599 ->
                        if (attempt >= maxAttempts) {
                            UploadDecision.Failed(UploadFailure.Server(status))
                        } else {
                            UploadDecision.Retry(wait(attempt, outcome.retryAfter.takeIf { status == 429 || status == 503 }))
                        }
                    else -> UploadDecision.Failed(UploadFailure.Rejected(status))
                }
            }
        }

    /** Whether [signed] expires within [expiryMargin] of [now] (or has): sign again before the attempt. */
    public fun needsResign(signed: SignedUpload, now: Instant): Boolean {
        val expiresAt = signed.expiresAt ?: return false
        return expiresAt - now < expiryMargin
    }

    private fun wait(attempt: Int, retryAfter: Duration?): Duration {
        val exponential = baseDelay * (1L shl (attempt - 1).coerceIn(0, 30)).toDouble()
        return minOf(retryAfter ?: exponential, maxDelay)
    }

    internal companion object {
        /** A 401 or 403, or a 400 that says the signature expired (GCS's `ExpiredToken`). */
        fun refusesSignature(status: Int, body: String): Boolean =
            status == 401 || status == 403 || (status == 400 && body.contains("expired", ignoreCase = true))
    }
}
