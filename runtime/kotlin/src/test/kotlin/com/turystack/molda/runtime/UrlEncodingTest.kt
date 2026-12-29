package com.turystack.molda.runtime

import kotlinx.datetime.Instant
import kotlinx.datetime.LocalDate
import java.math.BigDecimal
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals

class UrlEncodingTest {
    @Test
    fun aListRepeatsItsKeyAndNullIsTheTextNull() {
        val query = buildQuery {
            add("ids", listOf("a", "b"))
            add("owner", null)
            addIfNotNull("limit", null)
            addIfNotNull("page", 2)
        }
        assertEquals(listOf(QueryItem("ids", "a"), QueryItem("ids", "b"), QueryItem("owner", null), QueryItem("page", "2")), query)
        assertEquals("ids=a&ids=b&owner=null&page=2", UrlEncoding.queryString(query))
    }

    @Test
    fun aFieldIsLeftOutWhenAbsent() {
        val query = buildQuery {
            add("absent", Field.Absent)
            add("cleared", Field.Null)
            add("set", Field.Value(listOf(1, 2)))
            add("through-any", Field.Null as Any?)
        }
        assertEquals("cleared=null&set=1&set=2&through-any=null", UrlEncoding.queryString(query))
    }

    @Test
    fun valuesBecomeTheirWireText() {
        val query = buildQuery {
            add("status", PetStatus.Unknown("on hold"))
            add("priority", Priority.High)
            add("active", true)
            add("ratio", 1.0)
            add("half", 0.5)
            add("float", 0.1f)
            add("total", BigDecimal("1E+3"))
            add("day", LocalDate(2026, 1, 2))
            add("at", Instant.fromEpochSeconds(0))
            add("id", UUID.fromString("5f0c2a9e-3b1d-4c8e-9f2a-6d7e8b9c0a1b"))
            add("statuses", listOf(PetStatus.Sold, null))
        }
        assertEquals(
            "status=on%20hold&priority=3&active=true&ratio=1&half=0.5&float=0.1&total=1000&day=2026-01-02" +
                "&at=1970-01-01T00%3A00%3A00.000Z&id=5f0c2a9e-3b1d-4c8e-9f2a-6d7e8b9c0a1b&statuses=sold&statuses=null",
            UrlEncoding.queryString(query),
        )
    }

    @Test
    fun everythingOutsideTheUnreservedSetIsPercentEncoded() {
        assertEquals("a-b._~Z09", UrlEncoding.percentEncode("a-b._~Z09"))
        assertEquals("a%20b%2Bc%26d%3De%2Ff%3Fg%23h%25", UrlEncoding.percentEncode("a b+c&d=e/f?g#h%"))
        assertEquals("S%C3%A3o%20Paulo%F0%9F%98%80", UrlEncoding.percentEncode("São Paulo😀"))
        assertEquals("q%5B%5D=x%2Cy", UrlEncoding.queryString(listOf(QueryItem("q[]", "x,y"))))
        assertEquals("", UrlEncoding.queryString(emptyList()))
    }

    @Test
    fun aPathSegmentCannotLeaveItsSegment() {
        assertEquals("a%2Fb%3Fc", UrlEncoding.pathSegment("a/b?c"))
        assertEquals("42", UrlEncoding.pathSegment(42L))
        assertEquals("sold", UrlEncoding.pathSegment(PetStatus.Sold))
    }

    @Test
    fun theRequestUrlJoinsBasePathAndQuery() {
        val request = HttpRequest(HttpMethod.Get, "/api/v1/pets", query = listOf(QueryItem("ids", "a"), QueryItem("ids", "b")), baseUrl = "https://tury.dev/")
        assertEquals("https://tury.dev/api/v1/pets?ids=a&ids=b", request.url)
        assertEquals("https://tury.dev/api/v1/pets", request.copy(query = emptyList()).url)
    }

    @Test
    fun headersAreReadAndReplacedWhateverTheirCase() {
        val request = HttpRequest(HttpMethod.Get, "/", headers = mapOf("X-Trace" to "1")).withHeader("x-trace", "2").withHeader("Accept", "application/json")
        assertEquals(mapOf("x-trace" to "2", "accept" to "application/json"), request.headers)
        assertEquals("2", request.header("X-TRACE"))
        assertEquals("1", HttpRequest(HttpMethod.Get, "/", headers = mapOf("X-Trace" to "1")).header("x-trace"))
    }

    @Test
    fun onlyGetPutAndDeleteAreIdempotentByMethod() {
        assertEquals(
            mapOf(HttpMethod.Get to true, HttpMethod.Post to false, HttpMethod.Put to true, HttpMethod.Patch to false, HttpMethod.Delete to true),
            HttpMethod.entries.associateWith { HttpRequest(it, "/").isIdempotent },
        )
    }
}
