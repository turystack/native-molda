package com.turystack.molda.runtime

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.datetime.Clock
import kotlinx.datetime.Instant
import java.util.UUID
import kotlin.time.Duration
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds

/**
 * Sends the app's language as `accept-language`, so the server answers its messages in it. A request that already
 * has one keeps it; a null [locale] sends none.
 */
public class LocaleMiddleware(private val locale: () -> String?) : Middleware {
    override suspend fun intercept(request: HttpRequest, next: suspend (HttpRequest) -> HttpResponse): HttpResponse {
        if (request.header(HEADER) != null) return next(request)
        val language = locale() ?: return next(request)
        return next(request.withHeader(HEADER, language))
    }

    private companion object {
        const val HEADER = "accept-language"
    }
}

/**
 * Where [BearerAuthMiddleware] gets the access token, and a new one when the API refuses it: the app's session store.
 * The realtime client reads the same provider (`RealtimeAuthorization.token`).
 */
public interface BearerTokenProvider {
    /** The token to send now; null sends the request without one. */
    public suspend fun token(): String?

    /** A new token after a 401 (stored, so [token] returns it from now on); null when there is none to get. */
    public suspend fun refreshToken(): String?
}

/**
 * Signs every request with `authorization: Bearer <token>` and, on a 401, refreshes the token once and sends the
 * request again, once. Refreshes are single-flight: however many requests get a 401 together, [refresh] runs once
 * and all of them retry with its token. A refresh that fails (null, or it throws) gives back the original 401, which
 * the client turns into its [ApiException]; so does a retry that is a 401 again. A request that already carries
 * `authorization` passes untouched.
 */
public class BearerAuthMiddleware(
    /** The current access token; null sends the request unsigned. */
    private val token: suspend () -> String?,
    /** Gets a new access token (and stores it, so [token] returns it from now on); null when it cannot. */
    private val refresh: suspend () -> String?,
) : Middleware {
    /** The same, from a [BearerTokenProvider]. */
    public constructor(provider: BearerTokenProvider) : this({ provider.token() }, { provider.refreshToken() })

    private val mutex = Mutex()

    // Bumped by every finished refresh: a request that saw an older one while it waited for the lock reuses it.
    @Volatile private var generation = 0L
    private var lastStaleToken: String? = null
    private var lastRefreshedToken: String? = null

    override suspend fun intercept(request: HttpRequest, next: suspend (HttpRequest) -> HttpResponse): HttpResponse {
        if (request.header(HEADER) != null) return next(request)
        val used = token()
        val response = next(signed(request, used))
        if (response.status != 401) return response
        val fresh = refreshed(used) ?: return response
        val retried = next(signed(request, fresh))
        return if (retried.status == 401) response else retried
    }

    private suspend fun refreshed(used: String?): String? {
        val seen = generation
        return mutex.withLock {
            // A refresh finished while this request waited: its result, success or failure, is this one's too.
            if (generation != seen) return@withLock lastRefreshedToken
            // This stale token was already replaced (an answer that came back late).
            if (used != null && used == lastStaleToken && lastRefreshedToken != null) return@withLock lastRefreshedToken
            val result = try {
                refresh()
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (failure: Exception) {
                null
            }
            lastStaleToken = used
            lastRefreshedToken = result
            generation += 1
            result
        }
    }

    private fun signed(request: HttpRequest, token: String?): HttpRequest =
        if (token == null) request else request.withHeader(HEADER, "Bearer $token")

    private companion object {
        const val HEADER = "authorization"
    }
}

/**
 * Sends a request once more when the failure looks passing, by the contract's rule: no answer at all, a 5xx, a 408 or
 * a 429. Only a request that is safe twice ([HttpRequest.isIdempotent]: GET, PUT, DELETE, or a POST or PATCH marked
 * so) is retried, and only once; a cancellation never is. It waits what `Retry-After` asks (one it cannot read counts
 * as none), or [delay] (1000 ms) when the answer does not say; an answer that asks more than [maximumWait] (5 s) is
 * returned as it is, for the app to show.
 */
public class RetryMiddleware(
    private val delay: Duration = 1000.milliseconds,
    private val maximumWait: Duration = 5.seconds,
    private val clock: Clock = Clock.System,
) : Middleware {
    /** How an attempt ended, as [retryWait] judges it. */
    public sealed interface Outcome {
        /** No answer: offline, timed out. */
        public data object NetworkFailure : Outcome

        /** The coroutine was cancelled. */
        public data object Cancelled : Outcome

        /** An answer, of any status. */
        public data class Response(val response: HttpResponse) : Outcome
    }

    /** How long to wait before sending [request] again after [attempt] (1 for the first) ended in [outcome], or null when it is not sent again. */
    public fun retryWait(request: HttpRequest, outcome: Outcome, attempt: Int, now: Instant = clock.now()): Duration? {
        if (!request.isIdempotent || attempt != 1) return null
        return when (outcome) {
            Outcome.Cancelled -> null
            Outcome.NetworkFailure -> delay
            is Outcome.Response -> {
                val status = outcome.response.status
                if (status != 408 && status != 429 && status !in 500..599) return null
                val wait = outcome.response.header("retry-after")?.let { RetryAfter.parse(it, now) } ?: delay
                if (wait <= maximumWait) wait else null
            }
        }
    }

    override suspend fun intercept(request: HttpRequest, next: suspend (HttpRequest) -> HttpResponse): HttpResponse {
        if (!request.isIdempotent) return next(request)
        val response = try {
            next(request)
        } catch (failure: MoldaException.Network) {
            delay(retryWait(request, Outcome.NetworkFailure, attempt = 1) ?: throw failure)
            return next(request)
        }
        val wait = retryWait(request, Outcome.Response(response), attempt = 1) ?: return response
        delay(wait)
        return next(request)
    }
}

/**
 * Gives every request an `x-request-id`, so a call is found in the server's logs. Placed before [RetryMiddleware], a
 * retry keeps the same id. A request that already has one keeps it.
 */
public class RequestIdMiddleware(
    private val header: String = "x-request-id",
    private val generate: () -> String = { UUID.randomUUID().toString() },
) : Middleware {
    override suspend fun intercept(request: HttpRequest, next: suspend (HttpRequest) -> HttpResponse): HttpResponse {
        if (request.header(header) != null) return next(request)
        return next(request.withHeader(header, generate()))
    }
}
