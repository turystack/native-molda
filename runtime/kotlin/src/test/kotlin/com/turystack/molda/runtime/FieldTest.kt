package com.turystack.molda.runtime

import kotlinx.serialization.EncodeDefault
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

@Serializable
data class UpdateProfileBody(
    @EncodeDefault(EncodeDefault.Mode.NEVER) @SerialName("display_name") val displayName: Field<String> = Field.Absent,
    @EncodeDefault(EncodeDefault.Mode.NEVER) @SerialName("birth_date") val birthDate: Field<kotlinx.datetime.LocalDate> = Field.Absent,
    @EncodeDefault(EncodeDefault.Mode.NEVER) val tags: Field<List<String>> = Field.Absent,
)

class FieldTest {
    private val everyJson = listOf(
        MoldaJson,
        Json,
        Json { encodeDefaults = true },
        Json { encodeDefaults = true; explicitNulls = false },
    )

    @Test
    fun anAbsentFieldWritesNoKeyInEveryJson() {
        everyJson.forEach { json ->
            assertEquals("{}", json.encodeToString(UpdateProfileBody.serializer(), UpdateProfileBody()))
        }
    }

    @Test
    fun aNullFieldWritesNullInEveryJson() {
        everyJson.forEach { json ->
            assertEquals("""{"display_name":null}""", json.encodeToString(UpdateProfileBody.serializer(), UpdateProfileBody(displayName = Field.Null)))
        }
    }

    @Test
    fun aValueFieldWritesItsValue() {
        val body = UpdateProfileBody(
            displayName = Field.Value("Ana"),
            birthDate = Field.Value(kotlinx.datetime.LocalDate(1990, 5, 17)),
            tags = Field.Value(listOf("a", "b")),
        )
        val text = MoldaJson.encodeToString(UpdateProfileBody.serializer(), body)
        assertEquals("""{"display_name":"Ana","birth_date":"1990-05-17","tags":["a","b"]}""", text)
        assertEquals(body, MoldaJson.decodeFromString(UpdateProfileBody.serializer(), text))
    }

    @Test
    fun aMissingKeyReadsAsAbsentAndNullAsNull() {
        val body = MoldaJson.decodeFromString(UpdateProfileBody.serializer(), """{"display_name":null,"tags":["x"]}""")
        assertEquals(Field.Null, body.displayName)
        assertEquals(Field.Absent, body.birthDate)
        assertEquals(Field.Value(listOf("x")), body.tags)
        // The plain Json too (explicitNulls on).
        assertEquals(Field.Absent, Json.decodeFromString(UpdateProfileBody.serializer(), "{}").displayName)
    }

    @Test
    fun helpersReadTheCases() {
        assertEquals(Field.Null, Field.of<String>(null))
        assertEquals(Field.Value("x"), Field.of("x"))
        assertEquals("x", Field.Value("x").valueOrNull())
        assertNull(Field.Null.valueOrNull())
        assertNull(Field.Absent.valueOrNull())
        assertFalse(Field.Absent.isPresent)
        assertTrue(Field.Null.isPresent)
        assertTrue(Field.Value(1).isPresent)
    }
}
