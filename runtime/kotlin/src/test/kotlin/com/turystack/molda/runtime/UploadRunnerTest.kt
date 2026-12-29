package com.turystack.molda.runtime

import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeout
import kotlinx.datetime.Instant
import kotlinx.serialization.json.Json
import java.io.File
import java.net.InetSocketAddress
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.coroutines.cancellation.CancellationException
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds

/** [UploadRunner] over a scripted attempt, and [HttpUrlConnectionUploadAttempt] against the JDK's own HTTP server. */
class UploadRunnerTest {
    private val now = Instant.fromEpochSeconds(1_800_000_000)
    private val signedA = SignedUpload("https://storage.test/a?sig=1", headers = mapOf("Content-Type" to "image/png"))
    private val signedB = SignedUpload("https://storage.test/a?sig=2", headers = mapOf("Content-Type" to "image/png"))
    private val files = mutableListOf<File>()

    private fun file(size: Int = 1000): File =
        File.createTempFile("molda-upload", ".bin").apply { writeBytes(ByteArray(size) { 7 }) }.also { files += it }

    @AfterTest
    fun clean() {
        files.forEach { it.delete() }
    }

    /** An attempt that answers from [outcomes] in order and keeps the signature each was sent to. */
    private class Scripted(vararg outcomes: UploadAttemptOutcome) : UploadAttempt {
        private val left = outcomes.toMutableList()
        val sentTo = mutableListOf<SignedUpload>()

        override suspend fun send(file: File, signed: SignedUpload, progress: TransferProgressHandler): UploadAttemptOutcome {
            sentTo += signed
            progress(TransferProgress(TransferProgress.Direction.Upload, file.length() / 2, file.length()))
            return left.removeAt(0)
        }
    }

    @Test
    fun `an expired signature is signed again and the file goes again from its first byte`() = runTest {
        val attempt = Scripted(UploadAttemptOutcome.Response(403, "Request has expired"), UploadAttemptOutcome.Response(200))
        val states = mutableListOf<UploadState>()
        val signed = mutableListOf<String>()
        val result = UploadRunner(attempt = attempt, clock = { now })
            .run(UploadJob("f1", file().path, signedA), { id -> signed += id; signedB }) { states += it }

        assertEquals(UploadRunResult.Succeeded, result)
        assertEquals(listOf("f1"), signed)
        assertEquals(listOf(signedA, signedB), attempt.sentTo)
        val upload = TransferProgress.Direction.Upload
        assertEquals(
            listOf(
                UploadState.Uploading(TransferProgress(upload, 0, 1000)),
                UploadState.Uploading(TransferProgress(upload, 500, 1000)),
                UploadState.Resigning,
                UploadState.Uploading(TransferProgress(upload, 0, 1000)),
                UploadState.Uploading(TransferProgress(upload, 500, 1000)),
                UploadState.Succeeded,
            ),
            states,
        )
    }

    @Test
    fun `a fresh signature refused again is forbidden, and a signature that cannot be fetched fails`() = runTest {
        val refused = UploadRunner(attempt = Scripted(UploadAttemptOutcome.Response(403), UploadAttemptOutcome.Response(403)), clock = { now })
            .run(UploadJob("f1", file().path, signedA), { signedB })
        assertEquals(UploadRunResult.Failed(UploadFailure.Forbidden(403)), refused)

        val offline = UploadRunner(attempt = Scripted(), clock = { now })
            .run(UploadJob("f1", file().path, null), { throw IllegalStateException("offline") })
        assertEquals(UploadRunResult.Failed(UploadFailure.Signing("offline")), offline)
    }

    @Test
    fun `no signature or one about to expire signs before the first attempt`() = runTest {
        for (job in listOf(UploadJob("f1", file().path, null), UploadJob("f2", file().path, signedA.copy(expiresAt = now + 10.seconds)))) {
            val attempt = Scripted(UploadAttemptOutcome.Response(204))
            assertEquals(UploadRunResult.Succeeded, UploadRunner(attempt = attempt, clock = { now }).run(job, { signedB }))
            assertEquals(listOf(signedB), attempt.sentTo)
        }
    }

    @Test
    fun `waits in the run, doubling, until the last attempt`() = runTest {
        val waits = mutableListOf<Duration>()
        val attempt = Scripted(*Array(5) { UploadAttemptOutcome.NoAnswer })
        val result = UploadRunner(attempt = attempt, clock = { now }, sleep = { waits += it })
            .run(UploadJob("f1", file().path, signedA), { signedB })
        assertEquals(UploadRunResult.Failed(UploadFailure.Network), result)
        assertEquals(listOf(1.seconds, 2.seconds, 4.seconds, 8.seconds), waits)
    }

    @Test
    fun `without inline retries a wait ends the run, for the caller to keep`() = runTest {
        val states = mutableListOf<UploadState>()
        val result = UploadRunner(attempt = Scripted(UploadAttemptOutcome.Response(503, retryAfter = 7.seconds)), clock = { now })
            .run(UploadJob("f1", file().path, signedA, attempt = 2), { signedB }, retryInline = false) { states += it }
        assertEquals(UploadRunResult.RetryLater(UploadJob("f1", files.last().path, signedA, attempt = 3), 7.seconds), result)
        assertEquals(UploadState.WaitingToRetry(4, now + 7.seconds), states.last())
    }

    @Test
    fun `a file that is not there fails, and a job is JSON for the worker`() = runTest {
        assertEquals(
            UploadRunResult.Failed(UploadFailure.FileMissing),
            UploadRunner(attempt = Scripted()).run(UploadJob("f1", "/nonexistent/file.bin", signedA), { signedB }),
        )
        val job = UploadJob("f1", "/data/f1.bin", signedA.copy(expiresAt = now), attempt = 2, resigns = 1, freshSignature = true)
        assertEquals(job, Json.decodeFromString<UploadJob>(Json.encodeToString(UploadJob.serializer(), job)))
    }

    @Test
    fun `over HttpURLConnection - the body streamed whole, a 403 re-signed, progress to the last byte`() = runBlocking {
        val bodies = Collections.synchronizedList(mutableListOf<Triple<String, String?, Int>>())
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/") { exchange ->
            val size = exchange.requestBody.readAllBytes().size
            bodies += Triple("${exchange.requestMethod} ${exchange.requestURI}", exchange.requestHeaders.getFirst("Content-Type"), size)
            val (status, body, retryAfter) = when (exchange.requestURI.query) {
                "sig=1" -> Triple(403, "<Error><Code>AccessDenied</Code><Message>Request has expired</Message></Error>", null)
                "sig=busy" -> Triple(503, "", "7")
                else -> Triple(200, "", null)
            }
            retryAfter?.let { exchange.responseHeaders.add("Retry-After", it) }
            val bytes = body.toByteArray()
            exchange.sendResponseHeaders(status, if (bytes.isEmpty()) -1 else bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
        server.start()
        try {
            val base = "http://127.0.0.1:${server.address.port}/bucket/f1"
            val progress = Collections.synchronizedList(mutableListOf<TransferProgress>())
            val big = file(size = 300_000)
            val result = UploadRunner(clock = { now }).run(
                UploadJob("f1", big.path, SignedUpload("$base?sig=1", headers = mapOf("Content-Type" to "image/png"))),
                { SignedUpload("$base?sig=2", headers = mapOf("Content-Type" to "image/png")) },
            ) { state -> if (state is UploadState.Uploading) progress += state.progress }

            assertEquals(UploadRunResult.Succeeded, result)
            assertEquals(
                listOf(Triple("PUT /bucket/f1?sig=1", "image/png", 300_000), Triple("PUT /bucket/f1?sig=2", "image/png", 300_000)),
                bodies.toList(),
            )
            // Each attempt starts from 0 (the run's report and the attempt's first) and goes up to every byte.
            assertEquals(300_000L, progress.last().completedBytes)
            assertEquals(4, progress.count { it.completedBytes == 0L })
            val second = progress.drop(progress.indexOfLast { it.completedBytes == 0L })
            assertEquals(second.sortedBy { it.completedBytes }, second)
            assertTrue(progress.all { it.totalBytes == 300_000L })

            val busy = HttpUrlConnectionUploadAttempt().send(file(10), SignedUpload("$base?sig=busy")) {}
            assertEquals(UploadAttemptOutcome.Response(503, "", 7.seconds), busy)

            server.stop(0)
            val unreachable = HttpUrlConnectionUploadAttempt().send(file(10), SignedUpload("$base?sig=2")) {}
            assertEquals(UploadAttemptOutcome.NoAnswer, unreachable)
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun `cancelling an attempt closes the connection instead of waiting for the answer`() = runBlocking {
        val received = CountDownLatch(1)
        val release = CountDownLatch(1)
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.executor = java.util.concurrent.Executors.newCachedThreadPool()
        server.createContext("/") { exchange ->
            exchange.requestBody.readAllBytes()
            received.countDown()
            release.await(10, TimeUnit.SECONDS) // never answers in time
            exchange.sendResponseHeaders(200, -1)
            exchange.close()
        }
        server.start()
        try {
            val attempt = async(Dispatchers.Default) {
                HttpUrlConnectionUploadAttempt().send(file(10), SignedUpload("http://127.0.0.1:${server.address.port}/f1")) {}
            }
            assertTrue(received.await(5, TimeUnit.SECONDS))
            val started = System.nanoTime()
            attempt.cancel()
            assertFailsWith<CancellationException> { withTimeout(5_000) { attempt.await() } }
            assertTrue((System.nanoTime() - started) / 1_000_000 < 3_000, "the cancel waited for the answer")
        } finally {
            release.countDown()
            server.stop(0)
        }
    }
}
