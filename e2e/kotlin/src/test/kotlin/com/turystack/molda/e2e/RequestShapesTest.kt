package com.turystack.molda.e2e

import com.turystack.molda.e2e.requestshapes.Account
import com.turystack.molda.e2e.requestshapes.AccountRequest
import com.turystack.molda.e2e.requestshapes.CreateTokenBody
import com.turystack.molda.e2e.requestshapes.Limit
import com.turystack.molda.e2e.requestshapes.ProfileRequest
import com.turystack.molda.e2e.requestshapes.RequestShapesApi
import com.turystack.molda.e2e.requestshapes.Role
import com.turystack.molda.runtime.Field
import com.turystack.molda.runtime.HttpBody
import com.turystack.molda.runtime.HttpResponse
import com.turystack.molda.runtime.MoldaJson
import com.turystack.molda.runtime.Validation
import com.turystack.molda.runtime.ValidationException
import com.turystack.molda.runtime.ValidationIssue
import com.turystack.molda.runtime.ValidationResult
import kotlinx.coroutines.test.runTest
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertSame
import kotlin.test.assertTrue

class RequestShapesTest {
    private val ana = AccountRequest(displayName = "Ana", password = "correct horse", role = Role.Admin)

    private val accountText =
        """{"account_id":"6f1c2d3e-4b5a-4c7d-8e9f-a0b1c2d3e4f5","created_at":"2026-01-01T10:00:00.000Z","display_name":"Ana","role":"admin","in":true}"""

    @Test
    fun theRequestShapeLeavesReadOnlyPropertiesOutAndTheResponseKeepsThem() = runTest {
        val server = Recorder { json(201, accountText) }
        val api = RequestShapesApi(server.configuration())
        val account = api.account.createAccount(xTenant = "acme", body = ana.copy(`in` = true, nickname = Field.Null))
        assertEquals("""{"display_name":"Ana","password":"correct horse","nickname":null,"role":"admin","in":true}""", server.last.bodyText)
        assertEquals("acme", server.last.header("x-tenant"))
        assertEquals(UUID.fromString("6f1c2d3e-4b5a-4c7d-8e9f-a0b1c2d3e4f5"), account.accountId)
        // A response leaves the writeOnly password out.
        assertNull(account.password)
        assertTrue(account.`in`)
        assertEquals(accountText, MoldaJson.encodeToString(Account.serializer(), account))
    }

    @Test
    fun aHeldRequestShapeIsTheRequestShapeToo() = runTest {
        val server = Recorder { json(200, """{"owner":$accountText}""") }
        val api = RequestShapesApi(server.configuration())
        val profile = api.account.replaceProfile(profileId = 5, body = ProfileRequest(owner = ana))
        assertEquals("Ana", profile.owner.displayName)
        assertEquals("application/merge-patch+json", server.last.header("content-type"))
        assertEquals("""{"owner":{"display_name":"Ana","password":"correct horse","role":"admin","in":false}}""", server.last.bodyText)
    }

    @Test
    fun aListBodyIsValidatedAsAWhole() = runTest {
        val server = Recorder { empty(204) }
        val api = RequestShapesApi(server.configuration(validateRequests = true))
        val empty = assertFailsWith<ValidationException> { api.account.createAccounts(emptyList()) }
        assertEquals(listOf(ValidationIssue(emptyList(), "too_small", mapOf("minimum" to "1", "origin" to "array", "inclusive" to "true"))), empty.issues)
        val short = assertFailsWith<ValidationException> { api.account.createAccounts(listOf(ana, ana.copy(password = "short"))) }
        assertEquals(listOf(listOf("1", "password")), short.issues.map { it.path })
        assertTrue(server.requests.isEmpty())
        api.account.createAccounts(listOf(ana))
        assertEquals(1, server.requests.size)
    }

    @Test
    fun aFormBodyIsUrlEncodedAndValidated() = runTest {
        val server = Recorder { HttpResponse(200, mapOf("content-type" to "text/plain"), "token-1".encodeToByteArray()) }
        val api = RequestShapesApi(server.configuration(validateRequests = true))
        assertEquals("token-1", api.session.createToken(CreateTokenBody(username = "ana maria", password = "p@ss")))
        val body = assertIs<HttpBody.Bytes>(server.last.body)
        assertEquals("application/x-www-form-urlencoded", body.contentType)
        assertEquals("username=ana%20maria&password=p%40ss", body.bytes().decodeToString())
    }

    @Test
    fun aBinaryBodyIsSentAsItIs() = runTest {
        val server = Recorder { empty(204) }
        val api = RequestShapesApi(server.configuration())
        api.account.uploadAvatar(UUID.fromString("6f1c2d3e-4b5a-4c7d-8e9f-a0b1c2d3e4f5"), byteArrayOf(9, 8))
        val body = assertIs<HttpBody.Bytes>(server.last.body)
        assertEquals("image/png", body.contentType)
        assertEquals(listOf<Byte>(9, 8), body.bytes().toList())
    }

    @Test
    fun aUnionOfPrimitivesIsAQueryValueAndValidatesAtItsOwnPath() = runTest {
        val server = Recorder { json(200, "[]") }
        val api = RequestShapesApi(server.configuration())
        api.session.search(limit = Limit.Variant1(5), `in` = "name")
        assertEquals("https://api.example.com/search?limit=5&in=name", server.last.url)
        api.session.search(limit = Limit.Variant2("all"))
        assertEquals("https://api.example.com/search?limit=all", server.last.url)

        assertEquals(
            ValidationResult.Failure(listOf(ValidationIssue(emptyList(), "too_small", mapOf("minimum" to "2", "origin" to "string", "inclusive" to "true")))),
            Validation.safeParse(Limit.Variant2("a")),
        )
        assertEquals(Limit.Variant1(5), MoldaJson.decodeFromString(Limit.serializer(), "5"))
        assertEquals(Limit.Variant2("all"), MoldaJson.decodeFromString(Limit.serializer(), "\"all\""))
    }

    @Test
    fun anEnumValueNamedUnknownKeepsItsOwnCase() {
        assertSame(Role.UnknownValue, MoldaJson.decodeFromString(Role.serializer(), "\"unknown\""))
        val other = MoldaJson.decodeFromString(Role.serializer(), "\"superuser\"")
        assertEquals(Role.Unknown("superuser"), other)
        assertSame(Role.Member, other.resolved())
    }
}
