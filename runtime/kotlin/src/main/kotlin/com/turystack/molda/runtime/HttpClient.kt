package com.turystack.molda.runtime

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.DeserializationStrategy
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json

/**
 * What every generated operation calls: it sets the base URL, runs the middlewares around the transport, gives each
 * attempt [HttpRequest.timeout] when the call sets one and [ClientConfiguration.timeout] otherwise, and turns the answer into the operation's type or a [MoldaException].
 *
 * - A status in `success`, or any 2xx, is an answer: its body is read with the deserializer. An empty body (and
 *   always 204, 205 and 304) is [Unit] for a [Unit] operation and null for a nullable type.
 * - Any other status is an [ApiException] read from the error body, `Retry-After` included.
 * - No answer is [MoldaException.Network]; a body the type cannot read, [MoldaException.Decoding].
 * - A cancelled coroutine stays cancelled: its [CancellationException] is rethrown, never wrapped.
 */
public class HttpClient(public val configuration: ClientConfiguration) {
    private val chain: suspend (HttpRequest) -> HttpResponse =
        configuration.middlewares.foldRight<Middleware, suspend (HttpRequest) -> HttpResponse>({ request -> sendOnce(request) }) { middleware, next ->
            { request: HttpRequest -> middleware.intercept(request, next) }
        }

    // Reads a missing nullable key as null, as Swift does; the configuration's own Json writes every null.
    private val decoding: Json = lenientDecoding(configuration.json)

    /** Sends [request] and reads the answer as [T]. */
    public suspend fun <T> send(request: HttpRequest, deserializer: DeserializationStrategy<T>, success: Set<Int>): T {
        val response = exchange(request, success)
        return decode(response, deserializer)
    }

    /** Sends [request] for an operation with no answer body. */
    public suspend fun send(request: HttpRequest, success: Set<Int>) {
        exchange(request, success)
    }

    /**
     * Sends [request] for an operation whose answer is not JSON (`text/plain`, a file): its body as it came, empty for
     * an empty answer.
     */
    public suspend fun sendBytes(request: HttpRequest, success: Set<Int>): ByteArray = exchange(request, success).body

    /**
     * Checks a request body against its schema when [ClientConfiguration.validateRequests] is on; throws
     * [ValidationException] when it breaks a rule. Generated code calls it before encoding the body.
     */
    public fun <T : Validatable> validate(value: T): T = if (configuration.validateRequests) Validation.parse(value) else value

    private suspend fun exchange(request: HttpRequest, success: Set<Int>): HttpResponse {
        // As Swift's: a call without a timeout of its own carries the configuration's to the middlewares and the transport.
        val response = chain(request.copy(baseUrl = configuration.baseUrl, timeout = request.timeout ?: configuration.timeout))
        if (response.status in success || response.isSuccessful) return response
        throw ErrorBody.exception(response)
    }

    private suspend fun sendOnce(request: HttpRequest): HttpResponse {
        // The call's own timeout, else the configuration's: per attempt, as a retry is another.
        val timeout = request.timeout ?: configuration.timeout
        val response = try {
            withTimeoutOrNull(timeout) { configuration.transport.send(request) }
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (failure: MoldaException) {
            throw failure
        } catch (failure: Throwable) {
            throw MoldaException.Network(failure)
        }
        return response ?: throw MoldaException.Network(RequestTimeoutException(timeout.toString()))
    }

    @Suppress("UNCHECKED_CAST")
    private fun <T> decode(response: HttpResponse, deserializer: DeserializationStrategy<T>): T {
        val isEmpty = response.status in EMPTY_STATUSES || response.body.isEmpty() || response.body.decodeToString().isBlank()
        if (deserializer === Unit.serializer() || deserializer.descriptor == Unit.serializer().descriptor) return Unit as T
        if (isEmpty) {
            if (deserializer.descriptor.isNullable) return null as T
            throw MoldaException.Decoding(IllegalStateException("Empty body for ${deserializer.descriptor.serialName} (status ${response.status})"))
        }
        return try {
            decoding.decodeFromString(deserializer, response.body.decodeToString())
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (failure: Exception) {
            throw MoldaException.Decoding(failure)
        }
    }

    private companion object {
        val EMPTY_STATUSES = setOf(204, 205, 304)
    }
}

/**
 * An attempt that took longer than its timeout ([HttpRequest.timeout], else [ClientConfiguration.timeout]); it reaches
 * the app inside [MoldaException.Network].
 */
public class RequestTimeoutException(timeout: String) : Exception("No answer within $timeout")
