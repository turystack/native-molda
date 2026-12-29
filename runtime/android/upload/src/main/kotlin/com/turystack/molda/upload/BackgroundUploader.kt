package com.turystack.molda.upload

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.turystack.molda.runtime.SignedUpload
import com.turystack.molda.runtime.UploadFailure
import com.turystack.molda.runtime.UploadJob
import com.turystack.molda.runtime.UploadPolicy
import com.turystack.molda.runtime.UploadRunResult
import com.turystack.molda.runtime.UploadRunner
import com.turystack.molda.runtime.UploadSigner
import com.turystack.molda.runtime.UploadState
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import java.io.File
import java.util.concurrent.TimeUnit
import kotlin.time.Duration.Companion.seconds

/**
 * Sends files to signed URLs in WorkManager (`UPL-8`): the upload goes on while the app is in the background, after
 * its process dies and after a reboot, reports its progress, waits and sends again when storage does not answer, and
 * asks the backend for a fresh signature when the one in hand was refused or is about to expire (ARCHITECTURE.md,
 * "Background upload"; the rules are [UploadPolicy]'s, run by [UploadRunner]).
 *
 * Create it once, in `Application.onCreate`, so a worker WorkManager starts in a new process finds [sign]; [sign] is
 * the generated client's `sign-upload` call for the file:
 *
 * ```kotlin
 * val uploader = BackgroundUploader(this) { id ->
 *     val answer = api.files.signUpload(id)
 *     SignedUpload(answer.url, headers = answer.headers, expiresAt = answer.expiresAt)
 * }
 * uploader.upload(file.id, photo, SignedUpload(answer.url, expiresAt = answer.expiresAt))
 * uploader.updates(file.id).collect { state -> row.state = state }
 * ```
 */
public class BackgroundUploader(
    context: Context,
    public val policy: UploadPolicy = UploadPolicy(),
    internal val sign: UploadSigner,
) {
    private val context = context.applicationContext

    init {
        current = this
    }

    /**
     * Sends [file] as the upload [id] (the backend's id of the file). [signed] is the backend's answer to `sign-upload`;
     * null, or one that expires within `policy.expiryMargin`, signs first. An upload under [id] still under way is left
     * as it is.
     */
    public fun upload(id: String, file: File, signed: SignedUpload?) {
        enqueue(UploadJob(id, file.path, signed), ExistingWorkPolicy.KEEP)
    }

    /** Stops the upload [id]: its work is cancelled, and its state ends [UploadState.Cancelled]. */
    public fun cancel(id: String) {
        WorkManager.getInstance(context).cancelUniqueWork(workName(id))
    }

    /** Sends [file] again as the upload [id] from its first attempt, signing first (the work's input is gone with it). */
    public fun retry(id: String, file: File) {
        enqueue(UploadJob(id, file.path, null), ExistingWorkPolicy.REPLACE)
    }

    /** The upload's state as WorkManager holds it, each change; null while it knows no upload [id]. */
    public fun updates(id: String): Flow<UploadState?> =
        WorkManager.getInstance(context).getWorkInfosForUniqueWorkFlow(workName(id)).map { infos ->
            infos.firstOrNull()?.let { UploadWorkData.state(it.state, it.runAttemptCount, it.progress, it.outputData) }
        }

    private fun enqueue(job: UploadJob, existing: ExistingWorkPolicy) {
        val request = OneTimeWorkRequestBuilder<MoldaUploadWorker>()
            .setInputData(UploadWorkData.input(job))
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setBackoffCriteria(
                BackoffPolicy.EXPONENTIAL,
                maxOf(policy.baseDelay, MINIMUM_BACKOFF).inWholeMilliseconds,
                TimeUnit.MILLISECONDS,
            )
            .addTag(TAG)
            .build()
        WorkManager.getInstance(context).enqueueUniqueWork(workName(job.id), existing, request)
    }

    internal companion object {
        /** The uploader the app created last: the worker reads its policy and its `sign`. */
        @Volatile
        var current: BackgroundUploader? = null

        const val TAG = "molda-upload"

        /** WorkManager's shortest backoff. */
        val MINIMUM_BACKOFF = 10.seconds

        fun workName(id: String): String = "molda-upload-$id"
    }
}

/**
 * One run of an upload: [UploadRunner] with `retryInline = false`. A re-sign happens in the run; a wait ends it with
 * `Result.retry()`, so WorkManager keeps it, and its number is `runAttemptCount + 1`. Progress goes out through
 * `setProgressAsync`, at most every 250 ms and at the last byte.
 */
public class MoldaUploadWorker(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
    override suspend fun doWork(): Result {
        val job = UploadWorkData.job(inputData) ?: return Result.failure(UploadWorkData.failure(UploadFailure.FileMissing))
        val uploader = BackgroundUploader.current
            ?: return Result.failure(UploadWorkData.failure(UploadFailure.Signing("no BackgroundUploader: create it in Application.onCreate")))
        val throttle = ProgressThrottle()
        val result = UploadRunner(uploader.policy).run(job.copy(attempt = runAttemptCount), uploader.sign, retryInline = false) { state ->
            when (state) {
                is UploadState.Uploading -> if (throttle.due(state.progress)) setProgressAsync(UploadWorkData.progress(state.progress))
                UploadState.Resigning -> setProgressAsync(UploadWorkData.resigning())
                else -> Unit
            }
        }
        return when (result) {
            UploadRunResult.Succeeded -> Result.success()
            is UploadRunResult.Failed -> Result.failure(UploadWorkData.failure(result.failure))
            is UploadRunResult.RetryLater -> Result.retry()
            UploadRunResult.Cancelled -> Result.failure(UploadWorkData.cancelled())
        }
    }
}
