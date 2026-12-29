package com.turystack.molda.runtime

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement

/**
 * A raw JSON value, for a schema with no type (`unknown`) and for [ApiException.metadata]. It is kotlinx's
 * [JsonElement] itself, so it carries its own serializer and every `jsonObject`/`jsonPrimitive` helper; Swift's
 * `JSONValue` is the same tree.
 */
public typealias JsonValue = JsonElement

/**
 * The JSON every generated type is read and written with. snake_case comes from each property's `@SerialName`, never
 * from a naming strategy. A key the type does not know is ignored, so a server can add a field without breaking an
 * old app.
 *
 * A `null` is written (`explicitNulls = true`), so a required nullable property reaches the server as `null`. An absent
 * optional writes no key: a plain optional left `null` and a [Field] left [Field.Absent] both carry
 * `@EncodeDefault(NEVER)`. Every other default is written (`encodeDefaults = true`), so a schema's `default` reaches the
 * server spelled out when the app sets nothing, as Swift does.
 *
 * Write with it; read with [MoldaDecodingJson]. Decoding with `MoldaJson` itself is strict: a required nullable key the
 * payload leaves out fails. [HttpClient] reads answers through [lenientDecoding], which takes a missing nullable key as
 * `null`, as Swift's `decodeIfPresent` does.
 */
public val MoldaJson: Json = Json {
    ignoreUnknownKeys = true
    explicitNulls = true
    encodeDefaults = true
}

/**
 * [json] for reading an answer: the same configuration, but a nullable property whose key is missing reads as `null`
 * instead of failing (`explicitNulls = false` only changes that on decode, since nothing is written with it).
 */
public fun lenientDecoding(json: Json): Json = Json(from = json) { explicitNulls = false }

/**
 * The JSON an app reads a payload with itself (a cached answer, a push notification, a fixture): [MoldaJson] as
 * [HttpClient] reads answers, so a required nullable key the payload leaves out is `null` instead of an error, as
 * Swift's `MoldaJSON.decoder()` reads it. Encoding goes through [MoldaJson].
 *
 * ```kotlin
 * val order = MoldaDecodingJson.decodeFromString(Order.serializer(), text)
 * ```
 */
public val MoldaDecodingJson: Json = lenientDecoding(MoldaJson)
