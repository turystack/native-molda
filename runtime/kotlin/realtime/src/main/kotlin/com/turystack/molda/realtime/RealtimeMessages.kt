package com.turystack.molda.realtime

import com.turystack.molda.runtime.MoldaDecodingJson
import com.turystack.molda.runtime.MoldaJson
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import java.util.Base64

/**
 * The AppSync Events WebSocket protocol, as its developer guide writes it
 * (https://docs.aws.amazon.com/appsync/latest/eventapi/event-api-websocket-protocol.html).
 */
internal object RealtimeMessages {
    /** The subprotocol every connection offers. */
    const val SUBPROTOCOL = "aws-appsync-event-ws"

    /** `header-<base64url of the authorization JSON, keys sorted, without padding>`. */
    fun authorizationSubprotocol(headers: Map<String, String>): String =
        "header-" + Base64.getUrlEncoder().withoutPadding().encodeToString(json(strings(headers)).encodeToByteArray())

    fun connectionInit(): String = json(JsonObject(mapOf("type" to JsonPrimitive("connection_init"))))

    fun subscribe(id: String, channel: String, authorization: Map<String, String>): String =
        json(
            JsonObject(
                sortedMapOf(
                    "authorization" to strings(authorization),
                    "channel" to JsonPrimitive(channel),
                    "id" to JsonPrimitive(id),
                    "type" to JsonPrimitive("subscribe"),
                ),
            ),
        )

    fun unsubscribe(id: String): String = json(JsonObject(sortedMapOf("id" to JsonPrimitive(id), "type" to JsonPrimitive("unsubscribe"))))

    /** One frame from the server, read loosely: what the client acts on. */
    class Incoming private constructor(
        val type: String,
        val id: String?,
        val connectionTimeoutMs: Int?,
        val events: List<JsonElement>,
        val errors: List<Pair<String, String>>,
    ) {
        companion object {
            fun parse(text: String): Incoming? {
                val message = try {
                    MoldaDecodingJson.parseToJsonElement(text) as? JsonObject
                } catch (_: Exception) {
                    null
                } ?: return null
                val type = (message["type"] as? JsonPrimitive)?.contentOrNull ?: return null
                // `event` is a list of JSON texts in the guide's example; a single text or a value as it stands is
                // read too.
                val events = when (val event = message["event"]) {
                    null -> emptyList()
                    is JsonArray -> event.map(::event)
                    else -> listOf(event(event))
                }
                val errors = (message["errors"] as? JsonArray).orEmpty().map { error ->
                    val fields = error as? JsonObject
                    ((fields?.get("errorType") as? JsonPrimitive)?.contentOrNull ?: "") to
                        ((fields?.get("message") as? JsonPrimitive)?.contentOrNull ?: "")
                }
                return Incoming(
                    type,
                    (message["id"] as? JsonPrimitive)?.contentOrNull,
                    (message["connectionTimeoutMs"] as? JsonPrimitive)?.intOrNull,
                    events,
                    errors,
                )
            }

            private fun event(element: JsonElement): JsonElement {
                val primitive = element as? JsonPrimitive
                if (primitive == null || !primitive.isString) return element
                return try {
                    MoldaDecodingJson.parseToJsonElement(primitive.content)
                } catch (_: Exception) {
                    element
                }
            }
        }
    }

    private fun strings(map: Map<String, String>): JsonObject = JsonObject(map.toSortedMap().mapValues { JsonPrimitive(it.value) })

    fun json(element: JsonElement): String = MoldaJson.encodeToString(JsonElement.serializer(), element)

    /** The payload's `type`, when it is an object with one. */
    fun typeOf(payload: JsonElement): String? = ((payload as? JsonObject)?.get("type") as? JsonPrimitive)?.takeIf { it.isString }?.content
}
