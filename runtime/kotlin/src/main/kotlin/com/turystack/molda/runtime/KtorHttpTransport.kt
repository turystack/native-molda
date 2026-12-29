package com.turystack.molda.runtime

import io.ktor.client.engine.HttpClientEngine
import io.ktor.client.plugins.onDownload
import io.ktor.client.plugins.onUpload
import io.ktor.client.request.headers
import io.ktor.client.request.request
import io.ktor.client.request.setBody
import io.ktor.client.request.url
import io.ktor.client.statement.readRawBytes
import io.ktor.content.ByteArrayContent
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.client.HttpClient as KtorClient
import io.ktor.http.HttpMethod as KtorMethod

/**
 * The default [HttpTransport], over a Ktor client. Ktor's engine is the app's choice (OkHttp or Android on a phone,
 * `MockEngine` in a test): pass it, or pass a whole client; with neither, Ktor takes the engine it finds on the
 * classpath, on the first request. The client only moves bytes: no Ktor plugin runs but its default body progress (a
 * request's `progress`), every status comes back as an
 * answer (Ktor's `expectSuccess` is off), and the timeout is the [HttpClient]'s (the request's [HttpRequest.timeout]).
 */
public class KtorHttpTransport private constructor(private val clientProvider: Lazy<KtorClient>) : HttpTransport {
    /** Over [client], configured by the app. Its `expectSuccess` must stay off, the default. */
    public constructor(client: KtorClient) : this(lazyOf(client))

    /** Over a plain client on [engine]. */
    public constructor(engine: HttpClientEngine) : this(lazy { KtorClient(engine) })

    /** Over a plain client on the engine Ktor finds on the classpath. */
    public constructor() : this(lazy { KtorClient() })

    override suspend fun send(request: HttpRequest): HttpResponse {
        val body = request.body
        val response = clientProvider.value.request {
            method = KtorMethod.parse(request.method.value)
            url(request.url)
            headers {
                request.headers.forEach { (name, value) ->
                    if (!name.equals(HttpHeaders.ContentType, ignoreCase = true) && !name.equals(HttpHeaders.ContentLength, ignoreCase = true)) {
                        append(name, value)
                    }
                }
            }
            if (body != null) setBody(ByteArrayContent(body.bytes(), ContentType.parse(request.header(HttpHeaders.ContentType) ?: body.contentType)))
            request.progress?.let { progress ->
                onUpload { sent, total -> progress(TransferProgress(TransferProgress.Direction.Upload, sent, total)) }
                onDownload { received, total -> progress(TransferProgress(TransferProgress.Direction.Download, received, total)) }
            }
        }
        val headers = response.headers.entries().associate { (name, values) -> name.lowercase() to values.joinToString(", ") }
        return HttpResponse(response.status.value, headers, response.readRawBytes())
    }
}
