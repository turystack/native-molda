package com.turystack.molda.e2e

import com.turystack.molda.e2e.cats.Cat
import com.turystack.molda.e2e.cats.CatsApi
import com.turystack.molda.e2e.cats.Dog
import com.turystack.molda.e2e.cats.DogBreed
import com.turystack.molda.e2e.cats.Pet
import com.turystack.molda.runtime.ApiException
import com.turystack.molda.runtime.ClientConfiguration
import com.turystack.molda.runtime.FieldError
import com.turystack.molda.runtime.KtorHttpTransport
import com.turystack.molda.runtime.MoldaJson
import com.turystack.molda.runtime.Validation
import com.turystack.molda.runtime.ValidationException
import com.turystack.molda.runtime.ValidationIssue
import com.turystack.molda.runtime.ValidationResult
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpStatusCode
import io.ktor.http.content.OutgoingContent
import io.ktor.http.headersOf
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertTrue

class CatsTest {
    private val tom = Cat(petType = "cat", name = "Tom", lives = 7)

    @Test
    fun anInvalidCatGivesZodIssues() {
        val cat = Cat(petType = "cat", name = "7", lives = 10, nicknames = listOf("a", "b", "c", "d"))
        val expected = listOf(
            ValidationIssue(listOf("name"), "too_small", mapOf("minimum" to "2", "origin" to "string", "inclusive" to "true")),
            ValidationIssue(listOf("name"), "invalid_format", mapOf("format" to "regex", "origin" to "string", "pattern" to "^[A-Za-z ]+$")),
            ValidationIssue(listOf("lives"), "too_big", mapOf("maximum" to "9", "origin" to "number", "inclusive" to "true")),
            ValidationIssue(listOf("nicknames"), "too_big", mapOf("maximum" to "3", "origin" to "array", "inclusive" to "true")),
        )
        assertEquals(ValidationResult.Failure(expected), Validation.safeParse(cat))
        // Through the union the variant is validated at the same path.
        assertEquals(ValidationResult.Failure(expected), Validation.safeParse(Pet.Cat(cat)))
        assertEquals(ValidationResult.Success(tom), Validation.safeParse(tom))
    }

    @Test
    fun anUnknownEnumValueAndAnUnknownDiscriminatorDecode() {
        val dog = MoldaJson.decodeFromString(Pet.serializer(), """{"pet_type":"dog","name":"Rex","breed":"husky"}""")
        assertEquals(Pet.Dog(Dog(petType = "dog", name = "Rex", breed = DogBreed.Unknown("husky"))), dog)
        assertFalse((dog as Pet.Dog).value.breed.isKnown)

        val bird = """{"pet_type":"bird","wings":2}"""
        val decoded = MoldaJson.decodeFromString(Pet.serializer(), bird)
        assertIs<Pet.Unknown>(decoded)
        assertEquals(bird, MoldaJson.encodeToString(Pet.serializer(), decoded))
    }

    @Test
    fun theDefaultIsWrittenAndTheDiscriminatorPicksTheCat() {
        val text = MoldaJson.encodeToString(Pet.serializer(), Pet.Cat(tom))
        assertEquals("""{"pet_type":"cat","name":"Tom","lives":7,"hunts":true}""", text)
        assertEquals(Pet.Cat(tom), MoldaJson.decodeFromString(Pet.serializer(), text))
    }

    // Through Ktor's MockEngine: the whole stack, as an app runs it.
    @Test
    fun a422ReachesTheAppAsApiExceptionWithItsCode() = runBlocking<Unit> {
        var sent: String? = null
        val engine = MockEngine { request ->
            sent = (request.body as OutgoingContent.ByteArrayContent).bytes().decodeToString()
            respond(
                """{"status_code":422,"code":"validation.invalid_payload","message":"The pet is invalid","errors":[{"path":"name","code":"too_small","message":"Too short"}],"request_id":"r-1"}""",
                HttpStatusCode.UnprocessableEntity,
                headersOf("content-type", "application/json"),
            )
        }
        val api = CatsApi(ClientConfiguration(baseUrl = CatsApi.servers.first(), transport = KtorHttpTransport(engine)))
        val failure = assertFailsWith<ApiException> { api.pet.createPet(Pet.Cat(tom)) }
        assertEquals(422, failure.status)
        assertEquals("validation.invalid_payload", failure.code)
        assertEquals("The pet is invalid", failure.message)
        assertEquals(listOf(FieldError("name", "too_small", "Too short")), failure.fieldErrors)
        assertEquals(setOf("request_id"), failure.metadata.keys)
        assertFalse(failure.isUnexpected)
        assertEquals("""{"pet_type":"cat","name":"Tom","lives":7,"hunts":true}""", sent)
    }

    @Test
    fun validateRequestsStopsABrokenBodyBeforeItLeaves() = runTest {
        val server = Recorder { json(201, "{}") }
        val api = CatsApi(server.configuration(validateRequests = true))
        val failure = assertFailsWith<ValidationException> { api.pet.createPet(Pet.Cat(tom.copy(lives = 0))) }
        assertEquals(listOf(listOf("lives")), failure.issues.map { it.path })
        assertTrue(server.requests.isEmpty())
    }
}
