package com.turystack.molda.runtime

import kotlinx.serialization.json.JsonElement
import java.io.ByteArrayOutputStream
import java.util.UUID

/**
 * A `multipart/form-data` body (RFC 7578), built part by part as a generated operation reads its schema's properties:
 * text parts, file parts and JSON parts. A null value adds nothing, as an absent property does; a list adds one part per
 * element under the same name. Swift's `MultipartFormData` writes the same bytes.
 *
 * ```kotlin
 * MultipartFormData().apply {
 *     append("caption", body.caption)
 *     appendFile("file", body.file, fileName = "file")
 * }.body()
 * ```
 */
public class MultipartFormData(
    /** What separates the parts; random by default, and never inside a part. */
    public val boundary: String = "molda-${UUID.randomUUID().toString().lowercase()}",
) {
    /** One part: its name, the file name when it is a file, its media type and bytes. */
    public class Part(
        public val name: String,
        public val fileName: String?,
        public val mediaType: String?,
        data: ByteArray,
    ) {
        private val content = data.copyOf()

        /** The part's bytes. */
        public val data: ByteArray get() = content.copyOf()

        override fun equals(other: Any?): Boolean =
            other is Part && other.name == name && other.fileName == fileName && other.mediaType == mediaType && other.content.contentEquals(content)

        override fun hashCode(): Int = listOf(name, fileName, mediaType, content.contentHashCode()).hashCode()

        override fun toString(): String = "Part(name=$name, fileName=$fileName, mediaType=$mediaType, ${content.size} bytes)"
    }

    private val added = ArrayList<Part>()

    /** The parts, in the order they were added. */
    public val parts: List<Part> get() = added.toList()

    /**
     * A text part of [value] as a URL writes it ([UrlEncoding.text]: a number in plain digits, an enum by its raw value,
     * a date-time in UTC with milliseconds); a list adds one part per element; null adds nothing.
     */
    public fun append(name: String, value: Any?) {
        when (value) {
            null -> Unit
            is Iterable<*> -> value.forEach { append(name, it) }
            else -> added.add(Part(name, null, null, UrlEncoding.text(value).encodeToByteArray()))
        }
    }

    /** A file part; null adds nothing. */
    public fun appendFile(name: String, data: ByteArray?, fileName: String?, mediaType: String = "application/octet-stream") {
        if (data == null) return
        added.add(Part(name, fileName, mediaType, data))
    }

    /** A part holding [element] as JSON (`application/json`); null adds nothing. */
    public fun appendJson(name: String, element: JsonElement?) {
        if (element == null) return
        added.add(Part(name, null, "application/json", MoldaJson.encodeToString(JsonElement.serializer(), element).encodeToByteArray()))
    }

    /** The `content-type` header, with the boundary. */
    public val contentType: String get() = "multipart/form-data; boundary=$boundary"

    /** The bytes on the wire, CRLF line ends. */
    public fun bytes(): ByteArray {
        val output = ByteArrayOutputStream()
        fun write(text: String) = output.write(text.encodeToByteArray())
        for (part in added) {
            write("--$boundary\r\n")
            var disposition = "Content-Disposition: form-data; name=\"${quoted(part.name)}\""
            if (part.fileName != null) disposition += "; filename=\"${quoted(part.fileName)}\""
            write("$disposition\r\n")
            if (part.mediaType != null) write("Content-Type: ${part.mediaType}\r\n")
            write("\r\n")
            output.write(part.data)
            write("\r\n")
        }
        write("--$boundary--\r\n")
        return output.toByteArray()
    }

    /** The body a request sends: [bytes] with [contentType]. */
    public fun body(): HttpBody = HttpBody.Bytes(bytes(), contentType)

    // A name or file name inside quotes: quotes, CR and LF percent-encoded, as browsers do.
    private fun quoted(text: String): String = text.replace("\"", "%22").replace("\r", "%0D").replace("\n", "%0A")
}

/**
 * An `application/x-www-form-urlencoded` body, with the query's rules: a list repeats its name, null adds nothing,
 * everything but RFC 3986's unreserved characters is percent-encoded (a space is `%20`). Swift's
 * `FormURLEncodedBody` writes the same text.
 *
 * ```kotlin
 * FormUrlEncodedBody().apply {
 *     append("user_name", body.userName)
 *     append("scopes", body.scopes)
 * }.body()
 * ```
 */
public class FormUrlEncodedBody {
    /** One `name=value`, before encoding. */
    public data class Entry(val name: String, val value: String)

    private val added = ArrayList<Entry>()

    /** The entries, in the order they were added. */
    public val entries: List<Entry> get() = added.toList()

    /** `name=value` of [value] as a URL writes it ([UrlEncoding.text]); a list repeats the name; null adds nothing. */
    public fun append(name: String, value: Any?) {
        when (value) {
            null -> Unit
            is Iterable<*> -> value.forEach { append(name, it) }
            else -> added.add(Entry(name, UrlEncoding.text(value)))
        }
    }

    /** The text on the wire: `name=Rex&tags=a&tags=b`. */
    public fun text(): String = added.joinToString("&") { "${UrlEncoding.percentEncode(it.name)}=${UrlEncoding.percentEncode(it.value)}" }

    /** The body a request sends, as `application/x-www-form-urlencoded`. */
    public fun body(): HttpBody = HttpBody.Bytes(text().encodeToByteArray(), CONTENT_TYPE)

    private companion object {
        const val CONTENT_TYPE = "application/x-www-form-urlencoded"
    }
}
