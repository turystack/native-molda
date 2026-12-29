package com.turystack.molda.runtime

import kotlinx.datetime.Instant
import kotlinx.datetime.LocalDate
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerializationException
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder

/**
 * OpenAPI's `format: date-time` as text, the same on both platforms (Swift's `DateTimeFormat`): RFC 3339, read with or
 * without fractional seconds and with `Z` or an offset (`2024-05-17T10:00:00Z`, `2024-05-17T10:00:00.123456-03:00`),
 * written in UTC with exactly three fraction digits (`2024-05-17T13:00:00.000Z`), as JavaScript's `toISOString` does.
 * Anything finer than a millisecond is cut on writing, never rounded up. Seconds are required; a leap second (`:60`),
 * a space for `T` and an offset without its colon are not RFC 3339 and do not parse.
 */
public object DateTimeFormat {
    /** The instant written in [text], or null when it is not an RFC 3339 date-time. */
    public fun parse(text: String): Instant? {
        if (text.length < 20) return null
        if (text[4] != '-' || text[7] != '-' || (text[10] != 'T' && text[10] != 't') || text[13] != ':' || text[16] != ':') return null
        val year = digits(text, 0, 4) ?: return null
        val month = digits(text, 5, 7) ?: return null
        val day = digits(text, 8, 10) ?: return null
        val hour = digits(text, 11, 13) ?: return null
        val minute = digits(text, 14, 16) ?: return null
        val second = digits(text, 17, 19) ?: return null
        if (hour >= 24 || minute >= 60 || second >= 60) return null
        val date = runCatching { LocalDate(year, month, day) }.getOrNull() ?: return null

        var index = 19
        var nanoseconds = 0
        if (text[index] == '.') {
            val start = index + 1
            index = start
            while (index < text.length && text[index] in '0'..'9') index += 1
            if (index == start) return null
            nanoseconds = text.substring(start, minOf(index, start + 9)).padEnd(9, '0').toInt()
        }

        if (index >= text.length) return null
        val offsetSeconds = when (text[index]) {
            'Z', 'z' -> if (index + 1 == text.length) 0 else return null
            '+', '-' -> {
                if (index + 6 != text.length || text[index + 3] != ':') return null
                val offsetHour = digits(text, index + 1, index + 3) ?: return null
                val offsetMinute = digits(text, index + 4, index + 6) ?: return null
                if (offsetHour >= 24 || offsetMinute >= 60) return null
                (if (text[index] == '+') 1 else -1) * (offsetHour * 3600 + offsetMinute * 60)
            }
            else -> return null
        }

        val seconds = date.toEpochDays().toLong() * 86_400 + hour * 3600 + minute * 60 + second - offsetSeconds
        return Instant.fromEpochSeconds(seconds, nanoseconds)
    }

    /** [instant] in UTC with milliseconds: `2024-05-17T13:00:00.000Z`. */
    public fun format(instant: Instant): String {
        val milliseconds = instant.toEpochMilliseconds()
        val seconds = Math.floorDiv(milliseconds, 1000L)
        val millisecond = Math.floorMod(milliseconds, 1000L).toInt()
        val days = Math.floorDiv(seconds, 86_400L)
        val secondOfDay = Math.floorMod(seconds, 86_400L).toInt()
        val date = LocalDate.fromEpochDays(days.toInt())
        return buildString {
            append(date.year.toString().padStart(4, '0')).append('-')
            append(date.monthNumber.toString().padStart(2, '0')).append('-')
            append(date.dayOfMonth.toString().padStart(2, '0')).append('T')
            append((secondOfDay / 3600).toString().padStart(2, '0')).append(':')
            append((secondOfDay % 3600 / 60).toString().padStart(2, '0')).append(':')
            append((secondOfDay % 60).toString().padStart(2, '0')).append('.')
            append(millisecond.toString().padStart(3, '0')).append('Z')
        }
    }

    private fun digits(text: String, start: Int, end: Int): Int? {
        var value = 0
        for (index in start until end) {
            val character = text[index]
            if (character !in '0'..'9') return null
            value = value * 10 + (character - '0')
        }
        return value
    }
}

/**
 * A `date-time` as [Instant], through [DateTimeFormat]: generated code names it on every date-time property
 * (`@Serializable(with = InstantSerializer::class)`), since kotlinx's own writes as many fraction digits as the instant
 * has (`10:00:00Z`, `10:00:00.123456Z`).
 */
public object InstantSerializer : KSerializer<Instant> {
    override val descriptor: SerialDescriptor = PrimitiveSerialDescriptor("com.turystack.molda.runtime.Instant", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: Instant): Unit = encoder.encodeString(DateTimeFormat.format(value))

    override fun deserialize(decoder: Decoder): Instant {
        val text = decoder.decodeString()
        return DateTimeFormat.parse(text) ?: throw SerializationException("\"$text\" is not an RFC 3339 date-time")
    }
}
