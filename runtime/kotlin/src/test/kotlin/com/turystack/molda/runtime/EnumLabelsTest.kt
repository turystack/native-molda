package com.turystack.molda.runtime

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

private val words = mapOf(
    "pet.enums.PetStatus.available" to "Disponível",
    "pet.enums.PetStatus.sold" to "Vendido",
    OpenEnumLabel.UNKNOWN_KEY to "Outro",
)

private val petStatusOptions: List<EnumOption<PetStatus>> = listOf(PetStatus.Available, PetStatus.Pending, PetStatus.Sold).map { it.option }

class EnumLabelsTest {
    @Test
    fun aKnownValueReadsItsOwnWords() {
        assertEquals("Disponível", PetStatus.Available.label { words[it] })
    }

    @Test
    fun aKnownValueWithoutWordsReadsItsRawValue() {
        assertEquals("pending", PetStatus.Pending.label { words[it] })
        assertEquals("2", Priority.Medium.label { null })
    }

    @Test
    fun anUnknownValueReadsTheNeutralWords() {
        assertEquals("molda.enums.unknown", PetStatus.Unknown("adopted").labelKey)
        assertEquals("Outro", PetStatus.Unknown("adopted").label { words[it] })
        assertEquals("adopted", PetStatus.Unknown("adopted").label { null })
    }

    @Test
    fun anOptionIsTheRawValueAsTextAndTheKey() {
        assertEquals(EnumOption("sold", "pet.enums.PetStatus.sold", PetStatus.Sold), PetStatus.Sold.option)
        assertEquals("1", Priority.Low.option.id)
        assertEquals(listOf("Disponível", "pending", "Vendido"), petStatusOptions.map { option -> option.label { words[it] } })
    }

    @Test
    fun anOptionIdReadsBackAsTheValue() {
        assertEquals(PetStatus.Sold, PetStatus.Serializer.fromOptionId("sold"))
        assertEquals(PetStatus.Unknown("adopted"), PetStatus.Serializer.fromOptionId("adopted"))
        assertEquals(Priority.Medium, Priority.Serializer.fromOptionId("2"))
        assertEquals(Priority.Unknown(9), Priority.Serializer.fromOptionId("9"))
        assertEquals(null, Priority.Serializer.fromOptionId("two"))
    }

    @Test
    fun anUnknownSelectionJoinsTheOptionsWithTheNeutralLabel() {
        val options = petStatusOptions.including(PetStatus.Unknown("adopted"))
        assertEquals(listOf("available", "pending", "sold", "adopted"), options.map { it.id })
        assertEquals(OpenEnumLabel.UNKNOWN_KEY, options.last().labelKey)
        assertEquals(petStatusOptions, petStatusOptions.including(PetStatus.Sold))
        assertEquals(petStatusOptions, petStatusOptions.including(null))
    }
}

private data class Signup(val name: String, val email: String, val nickname: String) : Validatable {
    override fun validate(context: ValidationContext) {
        context.string(name, at = "name", minLength = 2)
        context.string(email, at = "email", format = StringFormat.Email)
        context.string(nickname, at = "nickname", minLength = 3)
    }
}

class ValidationByFieldTest {
    private val signup = Signup("A", "nope", "ab")

    @Test
    fun onlyJudgesTheFieldsOfTheStep() {
        assertEquals(listOf("name", "email"), Validation.safeParse(signup, only = listOf("name", "email")).issues.map { it.dottedPath })
        assertTrue(Validation.safeParse(Signup("Ana", "ana@example.com", "a"), only = listOf("name", "email")) is ValidationResult.Success)
        assertFailsWith<ValidationException> { Validation.parse(signup, only = listOf("nickname")) }
    }

    @Test
    fun issuesForAFieldAreWhatTheFormShowsUnderIt() {
        val result = Validation.safeParse(signup)
        assertEquals(listOf("invalid_email"), result.issuesFor("email").map { it.messageKey })
        assertEquals(listOf("too_small"), result.issuesFor("name").map { it.messageKey })
        assertTrue(result.issuesFor("missing").isEmpty())
        assertEquals(setOf("email", "name", "nickname"), result.issues.byField.keys)
    }
}
