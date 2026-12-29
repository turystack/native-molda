package com.turystack.molda.runtime

import kotlinx.datetime.Instant
import kotlinx.datetime.LocalDate
import kotlinx.serialization.EncodeDefault
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import java.math.BigDecimal
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse

@Serializable
data class Invoice(
    @Serializable(with = BigDecimalSerializer::class) val total: BigDecimal,
    @Serializable(with = UuidSerializer::class) val id: UUID,
    val issued: LocalDate,
    @EncodeDefault(EncodeDefault.Mode.NEVER) @Serializable(with = InstantSerializer::class) val paid: Instant? = null,
)

@Serializable
data class Assignment(val assignee: String?, val link: String)

class ScalarSerializerTest {
    @Test
    fun appDecodingReadsAMissingNullableKeyAsNullAsHttpClientDoes() {
        val text = """{"link":"https://tury.dev/a"}"""
        assertFailsWith<SerializationException> { MoldaJson.decodeFromString(Assignment.serializer(), text) }
        assertEquals(Assignment(null, "https://tury.dev/a"), MoldaDecodingJson.decodeFromString(Assignment.serializer(), text))
        // Writing stays MoldaJson's: the required null is spelled out, and a / is never escaped.
        assertEquals("""{"assignee":null,"link":"https://tury.dev/a"}""", MoldaJson.encodeToString(Assignment.serializer(), Assignment(null, "https://tury.dev/a")))
    }

    @Test
    fun bytesInAUrlAreBase64() {
        assertEquals("+/8=", UrlEncoding.text(byteArrayOf(0xfb.toByte(), 0xff.toByte())))
        assertEquals(null, Base64ByteArraySerializer.bytesOfBase64("//4"))
    }

    private val id = "5f0c2a9e-3b1d-4c8e-9f2a-6d7e8b9c0a1b"

    @Test
    fun aDecimalReadsFromANumberAndFromAString() {
        val fromNumber = MoldaJson.decodeFromString(Invoice.serializer(), """{"total":12.30,"id":"$id","issued":"2026-11-22"}""")
        val fromString = MoldaJson.decodeFromString(Invoice.serializer(), """{"total":"12.30","id":"$id","issued":"2026-11-22"}""")
        assertEquals(BigDecimal("12.30"), fromNumber.total)
        assertEquals(BigDecimal("12.30"), fromString.total)
    }

    @Test
    fun aDecimalKeepsEveryDigitBothWays() {
        val big = BigDecimal("12345678901234567890.123456789")
        val text = MoldaJson.encodeToString(Invoice.serializer(), Invoice(big, UUID.fromString(id), LocalDate(2026, 11, 22)))
        assertEquals("""{"total":12345678901234567890.123456789,"id":"$id","issued":"2026-11-22"}""", text)
        assertEquals(big, MoldaJson.decodeFromString(Invoice.serializer(), text).total)
        assertEquals("""10""", MoldaJson.encodeToString(BigDecimalSerializer, BigDecimal("1E+1")))
    }

    @Test
    fun aDecimalRejectsWhatIsNotANumber() {
        assertFailsWith<SerializationException> { MoldaJson.decodeFromString(BigDecimalSerializer, "\"twelve\"") }
        assertFailsWith<SerializationException> { MoldaJson.decodeFromString(BigDecimalSerializer, "true") }
        assertFailsWith<SerializationException> { MoldaJson.decodeFromString(BigDecimalSerializer, "[1]") }
    }

    @Test
    fun aUuidReadsAnyVersionAndVariantWhileValidationIsStrict() {
        val legacy = "550e8400-e29b-01d4-c716-446655440000"
        assertEquals(UUID.fromString(legacy), MoldaJson.decodeFromString(UuidSerializer, "\"$legacy\""))
        assertFalse(StringFormat.Uuid.matches(legacy))
    }

    @Test
    fun aUuidReadsTheCanonicalFormOnly() {
        assertEquals(UUID.fromString(id), MoldaJson.decodeFromString(UuidSerializer, "\"$id\""))
        assertEquals(UUID.fromString(id), MoldaJson.decodeFromString(UuidSerializer, "\"${id.uppercase()}\""))
        assertFailsWith<SerializationException> { MoldaJson.decodeFromString(UuidSerializer, "\"1-1-1-1-1\"") }
        assertFailsWith<SerializationException> { MoldaJson.decodeFromString(UuidSerializer, "\"not-a-uuid\"") }
        assertEquals("\"$id\"", MoldaJson.encodeToString(UuidSerializer, UUID.fromString(id.uppercase())))
    }

    @Test
    fun aCalendarDateIsIsoAndNothingElse() {
        assertEquals(LocalDate(2024, 2, 29), MoldaJson.decodeFromString(LocalDate.serializer(), "\"2024-02-29\""))
        assertEquals("\"2024-02-29\"", MoldaJson.encodeToString(LocalDate.serializer(), LocalDate(2024, 2, 29)))
        assertFailsWith<IllegalArgumentException> { MoldaJson.decodeFromString(LocalDate.serializer(), "\"2023-02-29\"") }
        assertFailsWith<IllegalArgumentException> { MoldaJson.decodeFromString(LocalDate.serializer(), "\"2024-02-29T00:00:00Z\"") }
    }

    @Test
    fun aDateTimeReadsWithAndWithoutFractionalSecondsAndWritesMilliseconds() {
        val whole = MoldaJson.decodeFromString(InstantSerializer, "\"2026-11-22T10:15:30Z\"")
        val fractional = MoldaJson.decodeFromString(InstantSerializer, "\"2026-11-22T10:15:30.123Z\"")
        val withOffset = MoldaJson.decodeFromString(InstantSerializer, "\"2026-11-22T07:15:30-03:00\"")
        assertEquals(Instant.fromEpochSeconds(1_795_342_530), whole)
        assertEquals(Instant.fromEpochSeconds(1_795_342_530, 123_000_000), fractional)
        assertEquals(whole, withOffset)
        assertEquals("\"2026-11-22T10:15:30.000Z\"", MoldaJson.encodeToString(InstantSerializer, whole))
        assertEquals("\"2026-11-22T10:15:30.123Z\"", MoldaJson.encodeToString(InstantSerializer, fractional))
        assertEquals("\"2026-11-22T10:15:30.123Z\"", MoldaJson.encodeToString(InstantSerializer, Instant.fromEpochSeconds(1_795_342_530, 123_999_999)))
    }

    @Test
    fun anUnknownValueIsAJsonElement() {
        val value: JsonValue = MoldaJson.parseToJsonElement("""{"a":[1,"b",null]}""")
        assertEquals("""{"a":[1,"b",null]}""", MoldaJson.encodeToString(JsonValue.serializer(), value))
    }
}
