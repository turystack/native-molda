package com.turystack.molda.e2e

import com.turystack.molda.e2e.petstore.Category
import com.turystack.molda.e2e.petstore.FindPetsByStatusStatus
import com.turystack.molda.e2e.petstore.Pet
import com.turystack.molda.e2e.petstore.PetStatus
import com.turystack.molda.e2e.petstore.PetstoreApi
import com.turystack.molda.e2e.petstore.Tag
import com.turystack.molda.runtime.HttpBody
import com.turystack.molda.runtime.HttpMethod
import com.turystack.molda.runtime.MoldaException
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNull

class PetstoreTest {
    private val rex = """{"id":42,"name":"Rex","category":{"id":1,"name":"Dogs"},"photoUrls":["https://img/rex.png"],"tags":[{"id":7,"name":"good"}],"status":"sold"}"""

    @Test
    fun aCallThroughAStubReturnsTypedData() = runTest {
        val server = Recorder { json(200, rex) }
        val api = PetstoreApi(server.configuration())
        val pet = api.pet.getPetById(petId = 42)
        assertEquals(
            Pet(id = 42, name = "Rex", category = Category(1, "Dogs"), photoUrls = listOf("https://img/rex.png"), tags = listOf(Tag(7, "good")), status = PetStatus.Sold),
            pet,
        )
        assertEquals(HttpMethod.Get, server.last.method)
        assertEquals("https://api.example.com/pet/42", server.last.url)
    }

    @Test
    fun queryArraysRepeatTheirKey() = runTest {
        val server = Recorder { request -> json(200, if (request.path.startsWith("/pet/find")) "[$rex]" else rex) }
        val api = PetstoreApi(server.configuration())
        assertEquals(listOf("Rex"), api.pet.findPetsByTags(listOf("a b", "c")).map { it.name })
        assertEquals("https://api.example.com/pet/findByTags?tags=a%20b&tags=c", server.last.url)
        api.pet.findPetsByStatus(FindPetsByStatusStatus.Pending)
        assertEquals("https://api.example.com/pet/findByStatus?status=pending", server.last.url)
        api.pet.updatePetWithForm(petId = 1, name = "Max")
        assertEquals("https://api.example.com/pet/1?name=Max", server.last.url)
    }

    @Test
    fun headersBodiesAndAnswersOfEveryShape() = runTest {
        val server = Recorder { request ->
            when (request.path) {
                "/pet/1" -> empty(200)
                "/store/inventory" -> json(200, """{"available":3,"sold":1}""")
                "/user/login" -> json(200, "\"token-1\"")
                else -> json(200, """{"code":200,"type":"ok","message":"stored"}""")
            }
        }
        val api = PetstoreApi(server.configuration())

        api.pet.deletePet(petId = 1, apiKey = "secret")
        assertEquals(HttpMethod.Delete, server.last.method)
        assertEquals("secret", server.last.header("api_key"))
        assertNull(server.last.body)

        assertEquals(mapOf("available" to 3, "sold" to 1), api.store.getInventory())
        assertEquals("token-1", api.user.loginUser(username = "ana", password = "p@ss"))
        assertEquals("https://api.example.com/user/login?username=ana&password=p%40ss", server.last.url)

        val stored = api.pet.uploadFile(petId = 9, body = byteArrayOf(1, 2, 3), additionalMetadata = "front")
        assertEquals("stored", stored.message)
        val body = assertIs<HttpBody.Bytes>(server.last.body)
        assertEquals("application/octet-stream", body.contentType)
        assertEquals(listOf<Byte>(1, 2, 3), body.bytes().toList())
        assertEquals("https://api.example.com/pet/9/uploadImage?additionalMetadata=front", server.last.url)
    }

    @Test
    fun aBodyThatDoesNotReadIsADecodingFailure() = runTest {
        val api = PetstoreApi(Recorder { json(200, """{"id":"not a number"}""") }.configuration())
        assertIs<MoldaException.Decoding>(runCatching { api.pet.getPetById(1) }.exceptionOrNull())
    }
}
