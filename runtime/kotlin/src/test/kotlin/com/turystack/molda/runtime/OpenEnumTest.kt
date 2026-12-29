package com.turystack.molda.runtime

import kotlinx.serialization.EncodeDefault
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.builtins.ListSerializer
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertSame
import kotlin.test.assertTrue

// The shape the generator writes for `PetStatus: [available, pending, sold]`.
@Serializable(with = PetStatus.Serializer::class)
sealed interface PetStatus : OpenEnum<String> {
    data object Available : PetStatus { override val raw: String = "available"; override val labelKey: String = "pet.enums.PetStatus.available" }
    data object Pending : PetStatus { override val raw: String = "pending"; override val labelKey: String = "pet.enums.PetStatus.pending" }
    data object Sold : PetStatus { override val raw: String = "sold"; override val labelKey: String = "pet.enums.PetStatus.sold" }
    data class Unknown(override val raw: String) : PetStatus, OpenEnumUnknown<String>
    object Serializer : StringOpenEnumSerializer<PetStatus>("PetStatus", listOf(Available, Pending, Sold), ::Unknown)
}

// An integer enum: `Priority: [1, 2, 3]`.
@Serializable(with = Priority.Serializer::class)
sealed interface Priority : OpenEnum<Long> {
    data object Low : Priority { override val raw: Long = 1; override val labelKey: String = "pet.enums.Priority.low" }
    data object Medium : Priority { override val raw: Long = 2; override val labelKey: String = "pet.enums.Priority.medium" }
    data object High : Priority { override val raw: Long = 3; override val labelKey: String = "pet.enums.Priority.high" }
    data class Unknown(override val raw: Long) : Priority, OpenEnumUnknown<Long>
    object Serializer : IntegerOpenEnumSerializer<Priority>("Priority", listOf(Low, Medium, High), ::Unknown)
}

@Serializable
data class Pet(
    val name: String,
    val status: PetStatus,
    val priority: Priority? = null,
    @EncodeDefault(EncodeDefault.Mode.NEVER) @SerialName("nick_name") val nickName: Field<String> = Field.Absent,
)

class OpenEnumTest {
    @Test
    fun knownValuesDecodeToTheirCase() {
        val statuses = MoldaJson.decodeFromString(ListSerializer(PetStatus.serializer()), """["available","pending","sold"]""")
        assertEquals(listOf(PetStatus.Available, PetStatus.Pending, PetStatus.Sold), statuses)
        assertTrue(statuses.all { it.isKnown })
    }

    @Test
    fun anUnknownValueDecodesAndEncodesBackUnchanged() {
        val pet = MoldaJson.decodeFromString(Pet.serializer(), """{"name":"Rex","status":"adopted","priority":9}""")
        assertEquals(PetStatus.Unknown("adopted"), pet.status)
        assertEquals(Priority.Unknown(9), pet.priority)
        assertFalse(pet.status.isKnown)
        assertEquals("""{"name":"Rex","status":"adopted","priority":9}""", MoldaJson.encodeToString(Pet.serializer(), pet))
    }

    @Test
    fun aKnownValueRoundTrips() {
        val text = """{"name":"Rex","status":"sold","priority":3}"""
        val pet = MoldaJson.decodeFromString(Pet.serializer(), text)
        assertSame(PetStatus.Sold, pet.status)
        assertSame(Priority.High, pet.priority)
        assertEquals(text, MoldaJson.encodeToString(Pet.serializer(), pet))
    }

    @Test
    fun resolvedKeepsAKnownValueAndReplacesAnUnknownOne() {
        assertSame(PetStatus.Sold, PetStatus.Sold.resolved(PetStatus.Available))
        assertSame(PetStatus.Available, PetStatus.Unknown("adopted").resolved(PetStatus.Available))
        assertSame(Priority.Low, Priority.Unknown(7).resolved(Priority.Low))
    }

    @Test
    fun fromRawReadsAPathOrQueryValue() {
        assertSame(PetStatus.Pending, PetStatus.Serializer.fromRaw("pending"))
        assertEquals(PetStatus.Unknown("PENDING"), PetStatus.Serializer.fromRaw("PENDING"))
        assertEquals(listOf<PetStatus>(PetStatus.Available, PetStatus.Pending, PetStatus.Sold), PetStatus.Serializer.known)
    }

    @Test
    fun anIntegerEnumRejectsAValueThatIsNotAnInteger() {
        assertFailsWith<SerializationException> { MoldaJson.decodeFromString(Priority.serializer(), "1.5") }
        assertFailsWith<SerializationException> { MoldaJson.decodeFromString(Priority.serializer(), "\"1\"") }
        assertIs<Priority.Unknown>(MoldaJson.decodeFromString(Priority.serializer(), "42"))
    }

    @Test
    fun aWhenCoversEveryCase() {
        fun label(status: PetStatus): String = when (status) {
            PetStatus.Available, PetStatus.Pending, PetStatus.Sold -> "known"
            is PetStatus.Unknown -> "unknown ${status.raw}"
        }
        assertEquals("unknown adopted", label(PetStatus.Unknown("adopted")))
        assertEquals("known", label(PetStatus.Sold))
    }
}
