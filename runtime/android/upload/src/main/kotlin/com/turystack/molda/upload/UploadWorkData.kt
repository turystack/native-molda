package com.turystack.molda.upload

import androidx.work.Data
import androidx.work.WorkInfo
import com.turystack.molda.runtime.TransferProgress
import com.turystack.molda.runtime.UploadFailure
import com.turystack.molda.runtime.UploadJob
import com.turystack.molda.runtime.UploadState
import kotlinx.serialization.json.Json

/** What travels in WorkManager's data: the job in, the progress out while it runs, the failure out when it ends. */
internal object UploadWorkData {
    const val JOB = "molda.upload.job"
    const val PHASE = "molda.upload.phase"
    const val COMPLETED = "molda.upload.completedBytes"
    const val TOTAL = "molda.upload.totalBytes"
    const val FAILURE = "molda.upload.failure"
    const val STATUS = "molda.upload.status"
    const val MESSAGE = "molda.upload.message"

    private val json = Json { ignoreUnknownKeys = true }

    fun input(job: UploadJob): Data = Data.Builder().putString(JOB, json.encodeToString(UploadJob.serializer(), job)).build()

    fun job(data: Data): UploadJob? =
        data.getString(JOB)?.let { runCatching { json.decodeFromString(UploadJob.serializer(), it) }.getOrNull() }

    fun progress(progress: TransferProgress): Data =
        Data.Builder()
            .putString(PHASE, "uploading")
            .putLong(COMPLETED, progress.completedBytes)
            .putLong(TOTAL, progress.totalBytes ?: -1)
            .build()

    fun resigning(): Data = Data.Builder().putString(PHASE, "resigning").build()

    fun cancelled(): Data = Data.Builder().putString(FAILURE, "cancelled").build()

    fun failure(failure: UploadFailure): Data {
        val builder = Data.Builder()
        when (failure) {
            UploadFailure.Network -> builder.putString(FAILURE, "network")
            is UploadFailure.Server -> builder.putString(FAILURE, "server").putInt(STATUS, failure.status)
            is UploadFailure.Rejected -> builder.putString(FAILURE, "rejected").putInt(STATUS, failure.status)
            is UploadFailure.Forbidden -> builder.putString(FAILURE, "forbidden").putInt(STATUS, failure.status)
            is UploadFailure.Signing -> builder.putString(FAILURE, "signing").putString(MESSAGE, failure.message)
            UploadFailure.FileMissing -> builder.putString(FAILURE, "fileMissing")
        }
        return builder.build()
    }

    /** The failure an ended work's output names; null for a cancelled one or none. */
    fun failureOf(output: Data): UploadFailure? {
        val status = output.getInt(STATUS, 0)
        return when (output.getString(FAILURE)) {
            "network" -> UploadFailure.Network
            "server" -> UploadFailure.Server(status)
            "rejected" -> UploadFailure.Rejected(status)
            "forbidden" -> UploadFailure.Forbidden(status)
            "signing" -> UploadFailure.Signing(output.getString(MESSAGE).orEmpty())
            "fileMissing" -> UploadFailure.FileMissing
            else -> null
        }
    }

    /** A work's state as an upload's: WorkManager's state, its run count, its progress while it runs, its output. */
    fun state(state: WorkInfo.State, runAttemptCount: Int, progress: Data, output: Data): UploadState =
        when (state) {
            WorkInfo.State.BLOCKED -> UploadState.Queued
            WorkInfo.State.ENQUEUED ->
                if (runAttemptCount > 0) UploadState.WaitingToRetry(runAttemptCount + 1, null) else UploadState.Queued
            WorkInfo.State.RUNNING -> when (progress.getString(PHASE)) {
                "resigning" -> UploadState.Resigning
                else -> UploadState.Uploading(
                    TransferProgress(
                        TransferProgress.Direction.Upload,
                        progress.getLong(COMPLETED, 0),
                        progress.getLong(TOTAL, -1).takeIf { it >= 0 },
                    ),
                )
            }
            WorkInfo.State.SUCCEEDED -> UploadState.Succeeded
            WorkInfo.State.FAILED -> failureOf(output)?.let { UploadState.Failed(it) } ?: UploadState.Cancelled
            WorkInfo.State.CANCELLED -> UploadState.Cancelled
        }
}

/** Lets a progress report through at most every [intervalMillis], and always the last byte. */
internal class ProgressThrottle(
    private val intervalMillis: Long = 250,
    private val clock: () -> Long = { System.nanoTime() / 1_000_000 },
) {
    private var last = Long.MIN_VALUE

    fun due(progress: TransferProgress): Boolean {
        val now = clock()
        val complete = progress.totalBytes != null && progress.completedBytes >= progress.totalBytes!!
        if (!complete && last != Long.MIN_VALUE && now - last < intervalMillis) return false
        last = now
        return true
    }
}
