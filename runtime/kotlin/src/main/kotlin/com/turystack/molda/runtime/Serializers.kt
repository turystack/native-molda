package com.turystack.molda.runtime

import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerializationException
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonEncoder
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.JsonUnquotedLiteral
import java.math.BigDecimal
import java.util.Base64
import java.util.UUID

/**
 * A `decimal` number as [BigDecimal], with no trip through [Double]: it reads a JSON number (`12.30`) or a string
 * (`"12.30"`, what a server sends to keep precision) and writes a JSON number with every significant digit in its
 * shortest plain form ([plainDecimal]: `12.3`, never `1.23E+1`), as Swift's `Decimal` writes it.
 */
public object BigDecimalSerializer : KSerializer<BigDecimal> {
    override val descriptor: SerialDescriptor = PrimitiveSerialDescriptor("java.math.BigDecimal", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: BigDecimal) {
        if (encoder is JsonEncoder) encoder.encodeJsonElement(JsonUnquotedLiteral(plainDecimal(value)))
        else encoder.encodeString(plainDecimal(value))
    }

    override fun deserialize(decoder: Decoder): BigDecimal {
        val text = if (decoder is JsonDecoder) {
            val element = decoder.decodeJsonElement()
            if (element !is JsonPrimitive || element is JsonNull) throw SerializationException("Expected a decimal, got $element")
            element.content
        } else {
            decoder.decodeString()
        }
        return text.trim().toBigDecimalOrNull() ?: throw SerializationException("\"$text\" is not a decimal")
    }
}

/**
 * A `type: string, format: decimal` as [BigDecimal]: the form that keeps every digit of money on the wire. It reads a
 * string (`"19.99"`) or a JSON number (`19.99`) and writes a string with every significant digit (`"12.3"` for `12.30`,
 * never `"1.23E+1"`), as Swift's `DecimalStringFormat` does.
 */
public object BigDecimalStringSerializer : KSerializer<BigDecimal> {
    override val descriptor: SerialDescriptor = PrimitiveSerialDescriptor("java.math.BigDecimal.String", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: BigDecimal): Unit = encoder.encodeString(plainDecimal(value))

    override fun deserialize(decoder: Decoder): BigDecimal = BigDecimalSerializer.deserialize(decoder)
}

/**
 * A decimal in its shortest plain digits, the way Swift's `Decimal` writes one, which keeps no trailing zero:
 * `12.30` → `12.3`, `1E+3` → `1000`, `0.000` → `0`. JSON, a query and a form all write it so.
 */
public fun plainDecimal(value: BigDecimal): String =
    if (value.signum() == 0) "0" else value.stripTrailingZeros().toPlainString()

/**
 * A `uuid` string as [UUID]. It reads only the canonical 8-4-4-4-12 hex form ([UUID.fromString] alone takes
 * `1-1-1-1-1`), of any version and variant: reading what the server sent is not validating it, which
 * [StringFormat.Uuid] does for a request. It writes lowercase.
 */
public object UuidSerializer : KSerializer<UUID> {
    override val descriptor: SerialDescriptor = PrimitiveSerialDescriptor("java.util.UUID", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: UUID): Unit = encoder.encodeString(value.toString())

    override fun deserialize(decoder: Decoder): UUID {
        val text = decoder.decodeString()
        if (!CANONICAL.matches(text)) throw SerializationException("\"$text\" is not a UUID")
        return UUID.fromString(text)
    }

    private val CANONICAL = Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
}

/**
 * A `format: byte` (or a `binary` inside JSON) as [ByteArray], the way Swift's `Data` crosses JSON: standard base64
 * (RFC 4648 section 4, `+` and `/`) with `=` padding. Reading is as strict as Swift's `Data(base64Encoded:)`: the
 * length is a multiple of four and nothing outside the alphabet is allowed (no line break, no URL-safe `-`/`_`).
 */
public object Base64ByteArraySerializer : KSerializer<ByteArray> {
    override val descriptor: SerialDescriptor = PrimitiveSerialDescriptor("kotlin.ByteArray.Base64", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: ByteArray): Unit = encoder.encodeString(base64(value))

    override fun deserialize(decoder: Decoder): ByteArray {
        val text = decoder.decodeString()
        return bytesOfBase64(text) ?: throw SerializationException("\"$text\" is not base64")
    }

    /** [value] in standard base64 with padding: what JSON, a query and a url-encoded form write. */
    public fun base64(value: ByteArray): String = Base64.getEncoder().encodeToString(value)

    /** The bytes [text] holds, or `null` when it is not padded standard base64. */
    public fun bytesOfBase64(text: String): ByteArray? {
        if (text.length % 4 != 0) return null
        return try {
            Base64.getDecoder().decode(text)
        } catch (_: IllegalArgumentException) {
            null
        }
    }
}
