package com.turystack.molda.runtime

import kotlinx.datetime.Instant
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import java.math.BigDecimal

/**
 * How a value becomes text in a URL, the same on both platforms: a string as it is, a number in plain digits, a
 * boolean as `true`/`false`, an [OpenEnum] as its raw value, an [OpenUnion] as its wire value (a JSON string's
 * text, a JSON number in plain digits), a date-time in UTC with milliseconds ([DateTimeFormat]), a date or a UUID in
 * its ISO form, bytes in padded standard base64 ([Base64ByteArraySerializer.base64]); then every byte
 * outside RFC 3986's unreserved set (`A-Z a-z 0-9 - . _ ~`) is percent-encoded in UTF-8, a space as `%20`.
 */
public object UrlEncoding {
    /** A path parameter, encoded to sit between two `/`. */
    public fun pathSegment(value: Any): String = percentEncode(text(value))

    /** A query string from its items, in order: `ids=a&ids=b&owner=null`. */
    public fun queryString(items: List<QueryItem>): String =
        items.joinToString("&") { "${percentEncode(it.name)}=${percentEncode(it.value ?: "null")}" }

    /** The text of a parameter value, before encoding. */
    public fun text(value: Any): String =
        when (value) {
            is String -> value
            is OpenEnum<*> -> value.raw.toString()
            is OpenUnion -> text(value.toJsonElement())
            is JsonElement -> jsonText(value)
            is Instant -> DateTimeFormat.format(value)
            is BigDecimal -> plainDecimal(value)
            is ByteArray -> Base64ByteArraySerializer.base64(value)
            is Double -> if (value.isFinite()) value.toBigDecimal().stripTrailingZeros().toPlainString() else value.toString()
            is Float -> if (value.isFinite()) value.toString().toBigDecimal().stripTrailingZeros().toPlainString() else value.toString()
            else -> value.toString()
        }

    // A string's text, a number in plain digits (`10.0` is `10`), `true`/`false`, `null`; an object or a list as JSON.
    private fun jsonText(element: JsonElement): String {
        if (element is JsonNull) return "null"
        if (element !is JsonPrimitive) return element.toString()
        if (element.isString) return element.content
        return element.content.toBigDecimalOrNull()?.let { if (it.signum() == 0) "0" else it.stripTrailingZeros().toPlainString() } ?: element.content
    }

    /** Percent-encodes [text] in UTF-8, leaving only the unreserved characters. */
    public fun percentEncode(text: String): String {
        val builder = StringBuilder(text.length)
        for (byte in text.encodeToByteArray()) {
            val character = byte.toInt().toChar()
            if (byte >= 0 && (character.isLetterOrDigit() && character.code < 128 || character in "-._~")) {
                builder.append(character)
            } else {
                builder.append('%').append(HEX[(byte.toInt() shr 4) and 0x0F]).append(HEX[byte.toInt() and 0x0F])
            }
        }
        return builder.toString()
    }

    private const val HEX = "0123456789ABCDEF"
}

/**
 * Builds a request's query, the way generated code writes it: one call per parameter, in the document's order.
 *
 * ```kotlin
 * query = buildQuery {
 *     add("ids", ids)            // a list: ids=a&ids=b
 *     add("owner", owner)        // a Field: absent is left out, Null is owner=null
 *     addIfNotNull("limit", limit)
 * }
 * ```
 */
public class QueryBuilder {
    private val items = ArrayList<QueryItem>()

    /** [value] as one item, or one per element for a list; null is the text `null`. */
    public fun add(name: String, value: Any?) {
        when (value) {
            is Field<*> -> add(name, value)
            is Iterable<*> -> value.forEach { items.add(QueryItem(name, it?.let(UrlEncoding::text))) }
            else -> items.add(QueryItem(name, value?.let(UrlEncoding::text)))
        }
    }

    /** [Field.Absent] adds nothing, [Field.Null] the text `null`, [Field.Value] its value. */
    public fun add(name: String, field: Field<*>) {
        when (field) {
            Field.Absent -> Unit
            Field.Null -> items.add(QueryItem(name, null))
            is Field.Value -> add(name, field.value)
        }
    }

    /** [value] unless it is null: an optional parameter left out. */
    public fun addIfNotNull(name: String, value: Any?) {
        if (value != null) add(name, value)
    }

    /** The items, in the order they were added. */
    public fun build(): List<QueryItem> = items.toList()
}

/** A query built by [block]. */
public inline fun buildQuery(block: QueryBuilder.() -> Unit): List<QueryItem> = QueryBuilder().apply(block).build()
