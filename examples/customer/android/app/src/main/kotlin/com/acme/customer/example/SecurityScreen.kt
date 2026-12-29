package com.acme.customer.example

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import com.acme.customer.api.OtpChannel
import com.acme.customer.api.PostCustomerProfileChangePasswordBody
import com.acme.customer.api.PostCustomerProfileChangePasswordErrorCode
import com.acme.customer.api.PostCustomerProfileSendVerificationCodeBody
import com.acme.customer.api.PostCustomerProfileSendVerificationCodeErrorCode
import com.acme.customer.api.PostCustomerProfileVerifyContactBody
import com.acme.customer.api.PostCustomerProfileVerifyContactErrorCode
import com.acme.customer.api.fromOptionId
import com.acme.customer.api.options
import com.acme.customer.api.postCustomerProfileChangePasswordMutation
import com.acme.customer.api.postCustomerProfileSendVerificationCodeMutation
import com.acme.customer.api.postCustomerProfileVerifyContactMutation
import com.turystack.molda.query.MutationStatus
import com.turystack.molda.query.QueryKey
import com.turystack.molda.runtime.ApiException
import com.turystack.molda.runtime.FieldError
import com.turystack.molda.runtime.MoldaException
import com.turystack.molda.runtime.Validation
import com.turystack.molda.runtime.ValidationIssue
import com.turystack.molda.runtime.ValidationResult
import com.turystack.molda.runtime.issues
import com.turystack.molda.runtime.label
import com.turystack.molda.runtime.option
import com.turystack.nativeui.button.TuryButton
import com.turystack.nativeui.card.TuryCard
import com.turystack.nativeui.generated.TuryButtonVariant
import com.turystack.nativeui.generated.TurySpacing
import com.turystack.nativeui.otpinput.TuryOtpInput
import com.turystack.nativeui.page.TuryPage
import com.turystack.nativeui.passwordinput.TuryPasswordInput
import com.turystack.nativeui.segmentedcontrol.SegmentOption
import com.turystack.nativeui.segmentedcontrol.TurySegmentedControl
import kotlinx.coroutines.launch

/**
 * The password change and the contact verification: two writes, each checked before it is sent and each failure
 * read through its `<Operation>ErrorCode`.
 */
@Composable
fun SecurityScreen(model: AppModel) {
    TuryPage(title = Words.text("app.tab.security"), testId = "security.page") {
        Column(verticalArrangement = Arrangement.spacedBy(TurySpacing.Xl)) {
            PasswordSection(model)
            VerificationSection(model)
        }
    }
}

@Composable
fun PasswordSection(model: AppModel) {
    val change = remember { model.queryClient.mutation(model.api.password.postCustomerProfileChangePasswordMutation()) }
    val changeState by change.state.collectAsState()
    val scope = rememberCoroutineScope()
    var currentPassword by remember { mutableStateOf("") }
    var newPassword by remember { mutableStateOf("") }
    var issues by remember { mutableStateOf<List<ValidationIssue>>(emptyList()) }
    var serverErrors by remember { mutableStateOf<List<FieldError>>(emptyList()) }
    var notice by remember { mutableStateOf<Notice?>(null) }

    fun submit() {
        notice = null
        serverErrors = emptyList()
        val body = PostCustomerProfileChangePasswordBody(currentPassword = currentPassword.ifEmpty { null }, password = newPassword)
        val result = Validation.safeParse(body)
        issues = result.issues
        if (result !is ValidationResult.Success) return
        scope.launch {
            try {
                change.perform(body)
                currentPassword = ""
                newPassword = ""
                notice = Notice.Success(Words.text("app.password.changed"))
            } catch (error: MoldaException) {
                val apiError = error as? ApiException
                serverErrors = apiError?.fieldErrors.orEmpty()
                val code = apiError?.let { PostCustomerProfileChangePasswordErrorCode.of(it) }
                // The catalogue code in the app's words, the server's own sentence under it.
                notice = if (code != null && code.isKnown) Notice.Failure(code.label(Words.lookup), apiError.message) else Notice.Failure(Words.message(error))
            }
        }
    }

    TuryCard(testId = "password.card") {
        Header(title = Words.text("app.password.title"), description = Words.text("app.password.description"))
        Column(verticalArrangement = Arrangement.spacedBy(TurySpacing.Md)) {
            notice?.let { NoticeView(it, "password.notice") }
            TuryPasswordInput(
                label = Words.text("app.password.current"),
                value = currentPassword,
                onChange = { currentPassword = it },
                error = Words.fieldMessage("current_password", issues, serverErrors),
                testId = "password.current",
            )
            TuryPasswordInput(
                label = Words.text("app.password.new"),
                value = newPassword,
                onChange = { newPassword = it },
                error = Words.fieldMessage("password", issues, serverErrors),
                required = true,
                testId = "password.new",
            )
            TuryButton(
                label = Words.text("app.password.submit"),
                onPress = ::submit,
                loading = changeState.status == MutationStatus.Pending,
                testId = "password.submit",
            )
        }
    }
}

@Composable
fun VerificationSection(model: AppModel) {
    val send = remember { model.queryClient.mutation(model.api.verification.postCustomerProfileSendVerificationCodeMutation()) }
    // A verified contact changes the profile: refetch its reads, not the generated `verification` default.
    val verify = remember {
        model.queryClient.mutation(model.api.verification.postCustomerProfileVerifyContactMutation(), invalidates = listOf(QueryKey("profile")))
    }
    val sendState by send.state.collectAsState()
    val verifyState by verify.state.collectAsState()
    val scope = rememberCoroutineScope()
    var channelId by remember { mutableStateOf(OtpChannel.Email.option.id) }
    var code by remember { mutableStateOf("") }
    var issues by remember { mutableStateOf<List<ValidationIssue>>(emptyList()) }
    var notice by remember { mutableStateOf<Notice?>(null) }
    val channel = OtpChannel.fromOptionId(channelId) ?: OtpChannel.Email

    fun submit() {
        notice = null
        val body = PostCustomerProfileVerifyContactBody(channel = channel, code = code)
        val result = Validation.safeParse(body)
        issues = result.issues
        if (result !is ValidationResult.Success) return
        scope.launch {
            notice = try {
                verify.perform(body)
                code = ""
                Notice.Success(Words.text("app.verification.verified"))
            } catch (error: MoldaException) {
                val errorCode = (error as? ApiException)?.let { PostCustomerProfileVerifyContactErrorCode.of(it) }
                Notice.Failure(if (errorCode != null && errorCode.isKnown) errorCode.label(Words.lookup) else Words.message(error))
            }
        }
    }

    TuryCard(testId = "verification.card") {
        Header(title = Words.text("app.verification.title"), description = Words.text("app.verification.description"))
        Column(verticalArrangement = Arrangement.spacedBy(TurySpacing.Md)) {
            notice?.let { NoticeView(it, "verification.notice") }
            TurySegmentedControl(
                value = channelId,
                onChange = { channelId = it },
                options = OtpChannel.options.map { SegmentOption(id = it.id, label = it.label(Words.lookup)) },
                label = Words.text("app.verification.channel"),
                testId = "verification.channel",
            )
            TuryButton(
                label = Words.text("app.verification.send"),
                onPress = {
                    notice = null
                    scope.launch {
                        notice = try {
                            send.perform(PostCustomerProfileSendVerificationCodeBody(channel = channel))
                            Notice.Success(Words.text("app.verification.sent"))
                        } catch (error: MoldaException) {
                            val errorCode = (error as? ApiException)?.let { PostCustomerProfileSendVerificationCodeErrorCode.of(it) }
                            Notice.Failure(if (errorCode != null && errorCode.isKnown) errorCode.label(Words.lookup) else Words.message(error))
                        }
                    }
                },
                variant = TuryButtonVariant.Outline,
                loading = sendState.status == MutationStatus.Pending,
                testId = "verification.send",
            )
            TuryOtpInput(
                value = code,
                onChange = { code = it },
                label = Words.text("app.verification.code"),
                error = Words.fieldMessage("code", issues, emptyList()),
                testId = "verification.code",
            )
            TuryButton(
                label = Words.text("app.verification.verify"),
                onPress = ::submit,
                loading = verifyState.status == MutationStatus.Pending,
                testId = "verification.verify",
            )
        }
    }
}
