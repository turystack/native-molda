package com.acme.customer.example

import androidx.compose.runtime.Composable
import com.turystack.nativeui.alert.TuryAlert
import com.turystack.nativeui.generated.TuryIconName
import com.turystack.nativeui.generated.TuryTone

/** A line over a form: what the last write did. */
sealed interface Notice {
    data class Success(val title: String) : Notice

    data class Failure(val title: String, val detail: String? = null) : Notice
}

@Composable
fun NoticeView(notice: Notice, testId: String) {
    when (notice) {
        is Notice.Success -> TuryAlert(title = notice.title, tone = TuryTone.Success, icon = TuryIconName.Success, testId = testId)
        is Notice.Failure ->
            TuryAlert(title = notice.title, tone = TuryTone.Destructive, icon = TuryIconName.Error, description = notice.detail, testId = testId)
    }
}
