package com.acme.customer.example

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.acme.customer.api.PatchCustomerProfileBody
import com.acme.customer.api.PatchCustomerProfileBodyLocale
import com.acme.customer.api.PatchCustomerProfileErrorCode
import com.acme.customer.api.Profile
import com.acme.customer.api.fromOptionId
import com.acme.customer.api.getCustomerProfileQuery
import com.acme.customer.api.options
import com.acme.customer.api.patchCustomerProfileMutation
import com.turystack.molda.query.MutationStatus
import com.turystack.molda.runtime.ApiException
import com.turystack.molda.runtime.Field
import com.turystack.molda.runtime.FieldError
import com.turystack.molda.runtime.MoldaException
import com.turystack.molda.runtime.Validation
import com.turystack.molda.runtime.ValidationIssue
import com.turystack.molda.runtime.ValidationResult
import com.turystack.molda.runtime.issues
import com.turystack.molda.runtime.label
import com.turystack.nativeui.badge.TuryBadge
import com.turystack.nativeui.button.TuryButton
import com.turystack.nativeui.card.TuryCard
import com.turystack.nativeui.errorstate.TuryErrorState
import com.turystack.nativeui.generated.TuryInputAutocapitalize
import com.turystack.nativeui.generated.TuryInputKeyboard
import com.turystack.nativeui.generated.TurySpacing
import com.turystack.nativeui.generated.TuryTone
import com.turystack.nativeui.input.TuryInput
import com.turystack.nativeui.listrow.TuryListRow
import com.turystack.nativeui.loader.TuryLoader
import com.turystack.nativeui.page.TuryPage
import com.turystack.nativeui.select.SelectOption
import com.turystack.nativeui.select.TurySelect
import kotlinx.coroutines.launch

/**
 * The profile: a read (`getCustomerProfileQuery`) and an edit (`patchCustomerProfileMutation`), checked with
 * `Validation.safeParse` first, each issue under its field.
 */
@Composable
fun ProfileScreen(model: AppModel) {
    val profile = remember { model.queryClient.query(model.api.profile.getCustomerProfileQuery()) }
    // The generated default refetches the `profile` reads once the change lands.
    val save = remember { model.queryClient.mutation(model.api.profile.patchCustomerProfileMutation()) }
    val state by profile.state.collectAsState()
    val saveState by save.state.collectAsState()
    val scope = rememberCoroutineScope()

    var name by remember { mutableStateOf("") }
    var phone by remember { mutableStateOf("") }
    var localeId by remember { mutableStateOf<String?>(null) }
    var filledFrom by remember { mutableStateOf<Profile?>(null) }
    var issues by remember { mutableStateOf<List<ValidationIssue>>(emptyList()) }
    var serverErrors by remember { mutableStateOf<List<FieldError>>(emptyList()) }
    var notice by remember { mutableStateOf<Notice?>(null) }

    LaunchedEffect(state.data) {
        val data = state.data ?: return@LaunchedEffect
        if (filledFrom == data) return@LaunchedEffect
        filledFrom = data
        name = data.user.name
        phone = data.user.phone.orEmpty()
        localeId = data.user.locale
    }

    fun submit() {
        notice = null
        serverErrors = emptyList()
        val trimmedPhone = phone.trim()
        val body = PatchCustomerProfileBody(
            locale = localeId?.let { PatchCustomerProfileBodyLocale.fromOptionId(it) },
            name = name,
            phone = if (trimmedPhone.isEmpty()) Field.Null else Field.Value(trimmedPhone),
        )
        val result = Validation.safeParse(body)
        issues = result.issues
        if (result !is ValidationResult.Success) return
        scope.launch {
            try {
                save.perform(body)
                notice = Notice.Success(Words.text("app.profile.saved"))
            } catch (error: MoldaException) {
                serverErrors = (error as? ApiException)?.fieldErrors.orEmpty()
                val code = (error as? ApiException)?.let { PatchCustomerProfileErrorCode.of(it) }
                notice = Notice.Failure(if (code != null && code.isKnown) code.label(Words.lookup) else Words.message(error))
            }
        }
    }

    TuryPage(title = Words.text("app.profile.title"), onRefresh = { profile.refetch() }, testId = "profile.page") {
        val data = state.data
        val error = state.error
        when {
            data != null -> {
                val user = data.user
                // The value the server holds, as the enum: a language this build does not know is still drawn, last.
                val current = PatchCustomerProfileBodyLocale.fromOptionId(user.locale)
                val localeOptions = PatchCustomerProfileBodyLocale.options(including = current)
                    .map { SelectOption(id = it.id, label = it.label(Words.lookup)) }
                Column(verticalArrangement = Arrangement.spacedBy(TurySpacing.Lg)) {
                    notice?.let { NoticeView(it, "profile.notice") }
                    TuryCard(testId = "profile.summary") {
                        TuryListRow(
                            title = user.email,
                            description = Words.text("app.profile.email"),
                            testId = "profile.email",
                            rightSection = { VerifiedBadge(user.emailVerified) },
                        )
                        TuryListRow(
                            title = user.phone ?: "—",
                            description = Words.text("app.profile.phone"),
                            testId = "profile.phoneSummary",
                            rightSection = { VerifiedBadge(user.phoneVerified) },
                        )
                    }
                    TuryInput(
                        label = Words.text("app.profile.name"),
                        value = name,
                        onChange = { name = it },
                        error = Words.fieldMessage("name", issues, serverErrors),
                        required = true,
                        autocapitalize = TuryInputAutocapitalize.Words,
                        testId = "profile.name",
                    )
                    TuryInput(
                        label = Words.text("app.profile.phone"),
                        value = phone,
                        onChange = { phone = it },
                        description = Words.text("app.profile.phoneHint"),
                        error = Words.fieldMessage("phone", issues, serverErrors),
                        keyboard = TuryInputKeyboard.Phone,
                        testId = "profile.phone",
                    )
                    TurySelect(
                        label = Words.text("app.profile.locale"),
                        value = localeId,
                        onChange = { localeId = it },
                        options = localeOptions,
                        error = Words.fieldMessage("locale", issues, serverErrors),
                        testId = "profile.locale",
                    )
                    TuryButton(
                        label = Words.text("app.profile.save"),
                        onPress = ::submit,
                        loading = saveState.status == MutationStatus.Pending,
                        testId = "profile.save",
                    )
                }
            }
            error != null ->
                TuryErrorState(
                    title = Words.text("app.profile.failed"),
                    description = Words.message(error),
                    retryLabel = Words.text("app.retry"),
                    onRetry = { scope.launch { profile.refetch() } },
                    testId = "profile.failed",
                )
            else -> TuryLoader(label = Words.text("app.profile.loading"), modifier = Modifier.fillMaxWidth().heightIn(min = 240.dp))
        }
    }
}

@Composable
fun VerifiedBadge(verified: Boolean) {
    TuryBadge(
        label = Words.text(if (verified) "app.profile.verified" else "app.profile.notVerified"),
        tone = if (verified) TuryTone.Success else TuryTone.Warning,
    )
}
