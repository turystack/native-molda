package com.turystack.molda.runtime

import kotlinx.serialization.json.Json
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds

/**
 * How a generated client talks to its server: where ([baseUrl]), over what ([transport]), through which steps
 * ([middlewares], the first one outermost), how long one attempt may take ([timeout]) and whether a request body is
 * checked against its schema before it leaves ([validateRequests]; a broken one throws [ValidationException] and is
 * never sent). Swift's `ClientConfiguration` takes the same arguments.
 */
public class ClientConfiguration(
    public val baseUrl: String,
    public val transport: HttpTransport = KtorHttpTransport(),
    public val middlewares: List<Middleware> = emptyList(),
    public val timeout: Duration = 10.seconds,
    public val validateRequests: Boolean = false,
    /** The JSON bodies are read and written with. */
    public val json: Json = MoldaJson,
)
