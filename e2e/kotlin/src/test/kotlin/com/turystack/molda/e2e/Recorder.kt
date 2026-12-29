package com.turystack.molda.e2e

import com.turystack.molda.runtime.ClientConfiguration
import com.turystack.molda.runtime.HttpRequest
import com.turystack.molda.runtime.HttpResponse
import com.turystack.molda.runtime.HttpTransport

/** A transport that keeps every request and answers with [answer]: the stub server of these tests. */
class Recorder(private val answer: (HttpRequest) -> HttpResponse) : HttpTransport {
    val requests = ArrayList<HttpRequest>()

    val last: HttpRequest get() = requests.last()

    override suspend fun send(request: HttpRequest): HttpResponse {
        requests.add(request)
        return answer(request)
    }

    fun configuration(validateRequests: Boolean = false): ClientConfiguration =
        ClientConfiguration(baseUrl = "https://api.example.com", transport = this, validateRequests = validateRequests)
}

fun json(status: Int, body: String): HttpResponse =
    HttpResponse(status, mapOf("content-type" to "application/json"), body.encodeToByteArray())

fun empty(status: Int): HttpResponse = HttpResponse(status)

/** The body as text, as the server would read it. */
val HttpRequest.bodyText: String? get() = body?.bytes()?.decodeToString()

/** native-ui's option, `SelectOption(id, label)`, as an app builds it: the generated code never imports native-ui. */
data class SelectOption(val id: String, val label: String)
