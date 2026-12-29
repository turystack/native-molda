package com.turystack.molda.query

import com.turystack.molda.runtime.ApiException
import com.turystack.molda.runtime.MoldaException
import kotlin.time.Duration
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds

/**
 * Whether a failed fetch is tried again, and after how long: [wait] of the error and of how many attempts failed so far
 * (this one included) is the wait before the next attempt, or `null` for none.
 *
 * [Runtime] (the default) is the web's `shouldRetry` with the runtime's own rule, the one `RetryMiddleware` follows
 * (`conformance/retry.json`): one more attempt, only when it can answer differently, which is no answer at all, a 5xx, a
 * 408 or a 429; it waits the answer's `Retry-After`, or 1000 ms, and a `Retry-After` over 5 seconds is not waited for. A
 * decoding failure, a validation, any other 4xx (a session that ended among them) and a cancellation answer the same
 * the second time. An app whose client already has `RetryMiddleware` uses [Never], or a read is tried four times.
 */
public class QueryRetry(private val decide: (error: MoldaException, failures: Int) -> Duration?) {
    /** How long to wait before trying again after the [failures]-th failure, or `null`. */
    public fun wait(error: MoldaException, failures: Int): Duration? = decide(error, failures)

    public companion object {
        /** The wait when the answer names none, as `RetryMiddleware`'s. */
        public val Delay: Duration = 1000.milliseconds

        /** The longest `Retry-After` still waited for, as `RetryMiddleware`'s. */
        public val MaximumRetryAfter: Duration = 5.seconds

        public val Runtime: QueryRetry = QueryRetry { error, failures ->
            if (failures != 1) return@QueryRetry null
            when (error) {
                is MoldaException.Network -> Delay
                is ApiException -> {
                    // RetryMiddleware's statuses: a 5xx, a 408 or a 429.
                    val retryable = error.status in 500..599 || error.status == 408 || error.status == 429
                    val wait = error.retryAfter ?: Delay
                    if (retryable && wait <= MaximumRetryAfter) wait else null
                }
                else -> null
            }
        }

        public val Never: QueryRetry = QueryRetry { _, _ -> null }
    }
}
