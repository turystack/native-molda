package com.turystack.molda.upload

import androidx.work.Data
import androidx.work.WorkInfo
import com.turystack.molda.runtime.SignedUpload
import com.turystack.molda.runtime.TransferProgress
import com.turystack.molda.runtime.UploadFailure
import com.turystack.molda.runtime.UploadJob
import com.turystack.molda.runtime.UploadState
import kotlinx.datetime.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The worker's data and a work's state as an upload's, on the JVM (the worker itself runs only on a device). */
class UploadWorkDataTest {
    private val upload = TransferProgress.Direction.Upload

    @Test
    fun `a job travels in the input data whole`() {
        val job = UploadJob(
            "f1", "/data/user/0/app/cache/f1.jpg",
            SignedUpload("https://storage.test/a?sig=1", headers = mapOf("Content-Type" to "image/jpeg"), expiresAt = Instant.fromEpochSeconds(1_800_000_000)),
        )
        assertEquals(job, UploadWorkData.job(UploadWorkData.input(job)))
        assertNull(UploadWorkData.job(Data.EMPTY))
    }

    @Test
    fun `every failure goes out and comes back`() {
        for (failure in listOf(
            UploadFailure.Network, UploadFailure.Server(502), UploadFailure.Rejected(413), UploadFailure.Forbidden(403),
            UploadFailure.Signing("offline"), UploadFailure.FileMissing,
        )) {
            assertEquals(failure, UploadWorkData.failureOf(UploadWorkData.failure(failure)))
        }
        assertNull(UploadWorkData.failureOf(UploadWorkData.cancelled()))
    }

    @Test
    fun `a work's state reads as the upload's`() {
        val none = Data.EMPTY
        assertEquals(UploadState.Queued, UploadWorkData.state(WorkInfo.State.ENQUEUED, 0, none, none))
        assertEquals(UploadState.Queued, UploadWorkData.state(WorkInfo.State.BLOCKED, 0, none, none))
        assertEquals(UploadState.WaitingToRetry(3, null), UploadWorkData.state(WorkInfo.State.ENQUEUED, 2, none, none))
        assertEquals(
            UploadState.Uploading(TransferProgress(upload, 400, 1000)),
            UploadWorkData.state(WorkInfo.State.RUNNING, 0, UploadWorkData.progress(TransferProgress(upload, 400, 1000)), none),
        )
        assertEquals(
            UploadState.Uploading(TransferProgress(upload, 0, null)),
            UploadWorkData.state(WorkInfo.State.RUNNING, 0, none, none),
        )
        assertEquals(UploadState.Resigning, UploadWorkData.state(WorkInfo.State.RUNNING, 1, UploadWorkData.resigning(), none))
        assertEquals(UploadState.Succeeded, UploadWorkData.state(WorkInfo.State.SUCCEEDED, 0, none, none))
        assertEquals(
            UploadState.Failed(UploadFailure.Forbidden(403)),
            UploadWorkData.state(WorkInfo.State.FAILED, 1, none, UploadWorkData.failure(UploadFailure.Forbidden(403))),
        )
        assertEquals(UploadState.Cancelled, UploadWorkData.state(WorkInfo.State.FAILED, 0, none, UploadWorkData.cancelled()))
        assertEquals(UploadState.Cancelled, UploadWorkData.state(WorkInfo.State.CANCELLED, 0, none, none))
    }

    @Test
    fun `progress goes out at most every 250 ms, and always at the last byte`() {
        var now = 0L
        val throttle = ProgressThrottle(clock = { now })
        assertTrue(throttle.due(TransferProgress(upload, 0, 1000)))
        now = 100
        assertFalse(throttle.due(TransferProgress(upload, 100, 1000)))
        now = 260
        assertTrue(throttle.due(TransferProgress(upload, 300, 1000)))
        now = 270
        assertTrue(throttle.due(TransferProgress(upload, 1000, 1000)))
    }
}
