package com.turystack.molda.runtime

import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.datetime.Clock
import kotlinx.datetime.Instant
import kotlinx.serialization.Serializable
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import kotlin.coroutines.cancellation.CancellationException
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds

/**
 * One file's upload as a run carries it: its id (the backend's id of the file), the file's path, the signature in
 * hand (null: sign first), and the counters [UploadPolicy.decide] reads. On Android it travels in the worker's input
 * data, as JSON.
 */
@Serializable
public data class UploadJob(
    val id: String,
    val file: String,
    val signed: SignedUpload? = null,
    /** The attempts made so far. */
    val attempt: Int = 0,
    val resigns: Int = 0,
    val freshSignature: Boolean = false,
)

/** Sends [file] once to [signed], telling [progress] as the bytes go; throws only when cancelled. */
public fun interface UploadAttempt {
    public suspend fun send(file: File, signed: SignedUpload, progress: TransferProgressHandler): UploadAttemptOutcome
}

/** How a run ended. */
public sealed interface UploadRunResult {
    public data object Succeeded : UploadRunResult

    public data class Failed(val failure: UploadFailure) : UploadRunResult

    /** A wait the caller keeps ([UploadRunner.run] with `retryInline = false`): run [job] again after [after]. */
    public data class RetryLater(val job: UploadJob, val after: Duration) : UploadRunResult

    public data object Cancelled : UploadRunResult
}

/**
 * Runs one upload's attempts by [policy] (ARCHITECTURE.md, "Background upload"): signs first when the job has no
 * signature or it is about to expire, sends, and follows each decision: a re-sign and an attempt at once, a wait and
 * an attempt, or the end. Android's `MoldaUploadWorker` runs it with `retryInline = false`, so WorkManager keeps the
 * waits; anything else may wait in the run.
 */
public class UploadRunner(
    private val policy: UploadPolicy = UploadPolicy(),
    private val attempt: UploadAttempt = HttpUrlConnectionUploadAttempt(),
    private val clock: () -> Instant = { Clock.System.now() },
    private val sleep: suspend (Duration) -> Unit = { delay(it) },
) {
    /** Runs [job] to its end, or to its next wait when [retryInline] is false, telling [onState] each state. */
    public suspend fun run(
        job: UploadJob,
        sign: UploadSigner,
        retryInline: Boolean = true,
        onState: (UploadState) -> Unit = {},
    ): UploadRunResult {
        val file = File(job.file)
        if (!file.isFile) return failed(UploadFailure.FileMissing, onState)
        var current = job
        val signed = current.signed
        if (signed == null || policy.needsResign(signed, clock())) {
            current = when (val result = resign(current, sign, onState)) {
                is Resigned.Ready -> result.job
                is Resigned.Refused -> return failed(result.failure, onState)
            }
        }
        while (true) {
            current = current.copy(attempt = current.attempt + 1)
            onState(UploadState.Uploading(TransferProgress(TransferProgress.Direction.Upload, 0, file.length())))
            val outcome = try {
                attempt.send(file, current.signed!!) { onState(UploadState.Uploading(it)) }
            } catch (cancelled: CancellationException) {
                onState(UploadState.Cancelled)
                throw cancelled
            }
            when (val decision = policy.decide(outcome, current.attempt, current.resigns, current.freshSignature)) {
                UploadDecision.Succeeded -> {
                    onState(UploadState.Succeeded)
                    return UploadRunResult.Succeeded
                }
                UploadDecision.Resign -> current = when (val result = resign(current, sign, onState)) {
                    is Resigned.Ready -> result.job
                    is Resigned.Refused -> return failed(result.failure, onState)
                }
                is UploadDecision.Retry -> {
                    current = current.copy(freshSignature = false)
                    onState(UploadState.WaitingToRetry(current.attempt + 1, clock() + decision.after))
                    if (!retryInline) return UploadRunResult.RetryLater(current, decision.after)
                    sleep(decision.after)
                }
                is UploadDecision.Failed -> return failed(decision.failure, onState)
                UploadDecision.Cancelled -> {
                    onState(UploadState.Cancelled)
                    return UploadRunResult.Cancelled
                }
            }
        }
    }

    private sealed interface Resigned {
        data class Ready(val job: UploadJob) : Resigned

        data class Refused(val failure: UploadFailure) : Resigned
    }

    private suspend fun resign(job: UploadJob, sign: UploadSigner, onState: (UploadState) -> Unit): Resigned {
        onState(UploadState.Resigning)
        val signed = try {
            sign.sign(job.id)
        } catch (cancelled: CancellationException) {
            onState(UploadState.Cancelled)
            throw cancelled
        } catch (error: Exception) {
            return Resigned.Refused(UploadFailure.Signing(error.message ?: error::class.simpleName ?: "sign failed"))
        }
        return Resigned.Ready(job.copy(signed = signed, resigns = job.resigns + 1, freshSignature = true))
    }

    private fun failed(failure: UploadFailure, onState: (UploadState) -> Unit): UploadRunResult {
        onState(UploadState.Failed(failure))
        return UploadRunResult.Failed(failure)
    }
}

/**
 * One attempt over `HttpURLConnection`: the file streamed as a fixed-length body (never held in memory), its progress
 * told per 64 KiB, the answer's status, the first 16 KiB of its body and `Retry-After` (seconds). No answer is
 * [UploadAttemptOutcome.NoAnswer]; cancelling the coroutine closes the connection.
 */
public class HttpUrlConnectionUploadAttempt(
    private val connectTimeout: Duration = 30.seconds,
    private val readTimeout: Duration = 60.seconds,
) : UploadAttempt {
    override suspend fun send(file: File, signed: SignedUpload, progress: TransferProgressHandler): UploadAttemptOutcome =
        coroutineScope {
            val connection = URI(signed.url).toURL().openConnection() as HttpURLConnection
            // A blocking socket ignores cancellation; closing the connection ends the wait.
            val closer = launch(start = CoroutineStart.UNDISPATCHED) {
                try {
                    awaitCancellation()
                } finally {
                    connection.disconnect()
                }
            }
            try {
                withContext(Dispatchers.IO) {
                    try {
                        exchange(connection, file, signed, progress)
                    } catch (error: IOException) {
                        ensureActive()
                        UploadAttemptOutcome.NoAnswer
                    }
                }
            } finally {
                closer.cancel()
            }
        }

    private fun kotlinx.coroutines.CoroutineScope.exchange(
        connection: HttpURLConnection,
        file: File,
        signed: SignedUpload,
        progress: TransferProgressHandler,
    ): UploadAttemptOutcome {
        val total = file.length()
        connection.requestMethod = signed.method
        connection.doOutput = true
        connection.instanceFollowRedirects = false
        connection.connectTimeout = connectTimeout.inWholeMilliseconds.toInt()
        connection.readTimeout = readTimeout.inWholeMilliseconds.toInt()
        connection.setFixedLengthStreamingMode(total)
        signed.headers.forEach { (name, value) -> connection.setRequestProperty(name, value) }

        var sent = 0L
        progress(TransferProgress(TransferProgress.Direction.Upload, 0, total))
        try {
            file.inputStream().use { input ->
                connection.outputStream.use { output ->
                    val buffer = ByteArray(CHUNK)
                    while (true) {
                        ensureActive()
                        val read = input.read(buffer)
                        if (read < 0) break
                        output.write(buffer, 0, read)
                        sent += read
                        progress(TransferProgress(TransferProgress.Direction.Upload, sent, total))
                    }
                }
            }
        } catch (broken: IOException) {
            // Storage may answer (a 403 for an expired signature) and close before the body is all sent: its answer,
            // when there is one, decides; none is no answer.
            ensureActive()
        }
        val status = connection.responseCode
        val stream = if (status >= 400) connection.errorStream else connection.inputStream
        val body = stream?.use { it.readNBytes(BODY_LIMIT) }?.decodeToString().orEmpty()
        val retryAfter = connection.getHeaderField("Retry-After")?.trim()?.toLongOrNull()?.seconds
        return UploadAttemptOutcome.Response(status, body, retryAfter)
    }

    private companion object {
        const val CHUNK = 64 * 1024
        const val BODY_LIMIT = 16 * 1024
    }
}
