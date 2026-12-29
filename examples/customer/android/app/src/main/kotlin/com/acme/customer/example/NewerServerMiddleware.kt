package com.acme.customer.example

import com.turystack.molda.runtime.HttpMethod
import com.turystack.molda.runtime.HttpRequest
import com.turystack.molda.runtime.HttpResponse
import com.turystack.molda.runtime.Middleware

/**
 * Answers the sessions list as a newer server would: one session signed in with a method this build does not know
 * (`passkey`) from a client it does not know (`kiosk`). The open enums decode them as `Unknown`, and the screen
 * draws the neutral words. Only installed when the launch intent asks for it.
 */
class NewerServerMiddleware : Middleware {
    override suspend fun intercept(request: HttpRequest, next: suspend (HttpRequest) -> HttpResponse): HttpResponse {
        val response = next(request)
        if (request.method != HttpMethod.Get || !request.path.endsWith("/customer/sessions") || response.status !in 200..299) return response
        val text = response.body.decodeToString()
            .replace("\"method\":\"code\"", "\"method\":\"passkey\"")
            .replace("\"client\":\"console\",\"created_at\":\"2026-09-03", "\"client\":\"kiosk\",\"created_at\":\"2026-09-03")
        return HttpResponse(response.status, response.headers, text.encodeToByteArray())
    }
}
