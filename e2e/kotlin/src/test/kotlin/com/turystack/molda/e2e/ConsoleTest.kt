package com.turystack.molda.e2e

import com.turystack.molda.e2e.console.AcmeConsoleApi
import com.turystack.molda.e2e.console.GetConsoleInvitationsLimit
import com.turystack.molda.e2e.console.GetConsoleRolesResponse
import com.turystack.molda.e2e.console.PaginationMeta
import com.turystack.molda.e2e.console.PaginationMetaCursorMode
import com.turystack.molda.e2e.console.PostConsoleSessionSignOutBody
import com.turystack.molda.runtime.MoldaDecodingJson
import com.turystack.molda.runtime.HttpMethod
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertSame
import kotlin.test.assertTrue

class ConsoleTest {
    @Test
    fun theFacadeReachesAnOperationWithAUnionQueryParameter() = runTest {
        val server = Recorder {
            json(200, """{"data":[],"meta":{"has_more":true,"limit":10,"next_cursor":"c2","previous_cursor":null,"mode":"cursor"}}""")
        }
        val api = AcmeConsoleApi(server.configuration())
        val page = api.invitation.getConsoleInvitations(limit = GetConsoleInvitationsLimit.Variant1(10.0), sort = "-created_at")
        assertTrue(page.data.isEmpty())
        // The contract's page-or-cursor union, picked by its `mode`.
        val meta = assertIs<PaginationMeta.Cursor>(page.meta)
        assertEquals("c2", meta.value.nextCursor)
        assertSame(PaginationMetaCursorMode.Cursor, meta.value.mode)
        assertEquals("https://api.example.com/api/v1/console/invitations?limit=10&sort=-created_at", server.last.url)
        assertEquals(HttpMethod.Get, server.last.method)
    }

    @Test
    fun aModeThisBuildDoesNotKnowDecodesAsUnknown() {
        val newer = MoldaDecodingJson.decodeFromString(GetConsoleRolesResponse.serializer(), """{"data":[],"meta":{"mode":"offset","offset":20}}""")
        assertIs<PaginationMeta.Unknown>(newer.meta)
    }

    @Test
    fun anEmptyBodyClassIsSentAsAnEmptyObject() = runTest {
        val server = Recorder { empty(204) }
        val api = AcmeConsoleApi(server.configuration(validateRequests = true))
        api.session.postConsoleSessionSignOut(PostConsoleSessionSignOutBody())
        assertEquals("{}", server.last.bodyText)
        assertEquals(HttpMethod.Post, server.last.method)
        assertEquals(PostConsoleSessionSignOutBody(), PostConsoleSessionSignOutBody())
    }
}
