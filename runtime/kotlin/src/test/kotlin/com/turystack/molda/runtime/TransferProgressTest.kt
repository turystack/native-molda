package com.turystack.molda.runtime

import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.engine.mock.toByteArray
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.runBlocking
import java.util.Collections
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class TransferProgressTest {
    @Test
    fun ktorReportsTheBodyGoingUpAndTheAnswerComingDown() = runBlocking<Unit> {
        val upload = ByteArray(512 * 1024) { 7 }
        val download = ByteArray(200 * 1024) { (it % 251).toByte() }
        var received = 0
        val engine = MockEngine { request ->
            received = request.body.toByteArray().size
            respond(download, HttpStatusCode.OK, headersOf(HttpHeaders.ContentLength, download.size.toString()))
        }
        val reports = Collections.synchronizedList(ArrayList<TransferProgress>())
        val request = HttpRequest(
            HttpMethod.Post,
            "/files",
            body = HttpBody.Bytes(upload, "application/octet-stream"),
            baseUrl = "https://api.tury.dev",
            progress = { reports.add(it) },
        )

        val answer = KtorHttpTransport(engine).send(request)

        assertEquals(200, answer.status)
        assertContentEquals(download, answer.body)
        assertEquals(upload.size, received)
        val uploads = reports.filter { it.direction == TransferProgress.Direction.Upload }
        val downloads = reports.filter { it.direction == TransferProgress.Direction.Download }
        assertTrue(uploads.isNotEmpty(), "upload reports: $reports")
        assertEquals(upload.size.toLong(), uploads.last().completedBytes)
        assertEquals(1.0, uploads.last().fractionCompleted)
        assertEquals(uploads.map { it.completedBytes }.sorted(), uploads.map { it.completedBytes })
        assertTrue(downloads.isNotEmpty(), "download reports: $reports")
        assertEquals(download.size.toLong(), downloads.last().completedBytes)
        assertTrue(downloads.all { it.totalBytes == download.size.toLong() })
    }

    @Test
    fun withoutAHandlerTheAnswerIsReadAsBefore() = runBlocking<Unit> {
        val engine = MockEngine { respond("ok", HttpStatusCode.OK) }
        val answer = KtorHttpTransport(engine).send(HttpRequest(HttpMethod.Get, "/", baseUrl = "https://api.tury.dev"))
        assertEquals(200, answer.status)
        assertEquals("ok", answer.body.decodeToString())
    }

    @Test
    fun withoutAContentLengthTheTotalIsUnknownAndTheLastReportHasEveryByte() = runBlocking<Unit> {
        val download = ByteArray(100 * 1024) { 3 }
        val engine = MockEngine { respond(download, HttpStatusCode.OK) }
        val reports = Collections.synchronizedList(ArrayList<TransferProgress>())

        val answer = KtorHttpTransport(engine).send(HttpRequest(HttpMethod.Get, "/", baseUrl = "https://api.tury.dev", progress = { reports.add(it) }))

        assertContentEquals(download, answer.body)
        val downloads = reports.filter { it.direction == TransferProgress.Direction.Download }
        assertTrue(downloads.isNotEmpty(), "download reports: $reports")
        assertTrue(downloads.all { it.totalBytes == null && it.fractionCompleted == null }, "download reports: $downloads")
        assertEquals(download.size.toLong(), downloads.last().completedBytes)
    }

    @Test
    fun theHandlerTravelsThroughTheMiddlewaresToTheTransport() = runBlocking<Unit> {
        val reports = ArrayList<TransferProgress>()
        val transport = HttpTransport { request ->
            request.progress?.invoke(TransferProgress(TransferProgress.Direction.Download, 3, 3))
            HttpResponse(200, body = byteArrayOf(1, 2, 3))
        }
        val client = HttpClient(
            ClientConfiguration(baseUrl = "https://api.tury.dev", transport = transport, middlewares = listOf(RequestIdMiddleware(), LocaleMiddleware { "pt-BR" })),
        )
        val body = client.sendBytes(HttpRequest(HttpMethod.Get, "/file", progress = { reports.add(it) }), setOf(200))
        assertContentEquals(byteArrayOf(1, 2, 3), body)
        assertEquals(listOf(TransferProgress(TransferProgress.Direction.Download, 3, 3)), reports)
        assertEquals(null, TransferProgress(TransferProgress.Direction.Upload, 1, null).fractionCompleted)
        assertEquals(1.0, TransferProgress(TransferProgress.Direction.Upload, 0, 0).fractionCompleted)
        // A compressed answer can read more than its Content-Length: the fraction stops at 1.
        assertEquals(1.0, TransferProgress(TransferProgress.Direction.Download, 150, 100).fractionCompleted)
    }
}
