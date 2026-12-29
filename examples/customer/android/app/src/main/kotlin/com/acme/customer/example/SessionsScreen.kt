package com.acme.customer.example

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.acme.customer.api.DeleteCustomerSessionsSessionIdErrorCode
import com.acme.customer.api.PostCustomerSessionsRevokeOthersBody
import com.acme.customer.api.Session
import com.acme.customer.api.deleteCustomerSessionsSessionIdMutation
import com.acme.customer.api.getCustomerSessionsQuery
import com.acme.customer.api.postCustomerSessionsRevokeOthersMutation
import com.turystack.molda.query.MutationStatus
import com.turystack.molda.runtime.ApiException
import com.turystack.molda.runtime.MoldaException
import com.turystack.molda.runtime.label
import com.turystack.nativeui.badge.TuryBadge
import com.turystack.nativeui.button.TuryButton
import com.turystack.nativeui.card.TuryCard
import com.turystack.nativeui.errorstate.TuryErrorState
import com.turystack.nativeui.generated.TuryButtonSize
import com.turystack.nativeui.generated.TuryButtonVariant
import com.turystack.nativeui.generated.TurySpacing
import com.turystack.nativeui.generated.TuryTone
import com.turystack.nativeui.listrow.TuryListRow
import com.turystack.nativeui.loader.TuryLoader
import com.turystack.nativeui.page.TuryPage
import java.util.UUID
import kotlinx.coroutines.launch

/**
 * Where the person is signed in (`getCustomerSessionsQuery`), and signing one session or every other one out
 * (`deleteCustomerSessionsSessionIdMutation`, `postCustomerSessionsRevokeOthersMutation`). Both writes refetch the
 * `session` reads by their generated default, so the list redraws from the server's answer.
 */
@Composable
fun SessionsScreen(model: AppModel) {
    val sessions = remember { model.queryClient.query(model.api.session.getCustomerSessionsQuery()) }
    val revokeOthers = remember { model.queryClient.mutation(model.api.session.postCustomerSessionsRevokeOthersMutation()) }
    val state by sessions.state.collectAsState()
    val revokeOthersState by revokeOthers.state.collectAsState()
    val scope = rememberCoroutineScope()
    var revoking by remember { mutableStateOf<UUID?>(null) }
    var notice by remember { mutableStateOf<Notice?>(null) }

    fun revoke(sessionId: UUID) {
        notice = null
        revoking = sessionId
        // A write per session: the helper takes the path parameter, the input is Unit.
        val mutation = model.queryClient.mutation(model.api.session.deleteCustomerSessionsSessionIdMutation(sessionId))
        scope.launch {
            try {
                mutation.perform(Unit)
            } catch (error: MoldaException) {
                val code = (error as? ApiException)?.let { DeleteCustomerSessionsSessionIdErrorCode.of(it) }
                notice = Notice.Failure(if (code != null && code.isKnown) code.label(Words.lookup) else Words.message(error))
            } finally {
                revoking = null
            }
        }
    }

    TuryPage(title = Words.text("app.sessions.title"), onRefresh = { sessions.refetch() }, testId = "sessions.page") {
        val data = state.data
        val error = state.error
        when {
            data != null -> Column(verticalArrangement = Arrangement.spacedBy(TurySpacing.Md)) {
                notice?.let { NoticeView(it, "sessions.notice") }
                data.data.forEach { session ->
                    TuryCard(testId = "sessions.card") {
                        Column(verticalArrangement = Arrangement.spacedBy(TurySpacing.Sm)) {
                            TuryListRow(
                                title = session.device ?: Words.text("app.sessions.unknownDevice"),
                                description = describe(session),
                                testId = "sessions.row",
                                rightSection = {
                                    if (session.current) {
                                        TuryBadge(label = Words.text("app.sessions.current"), tone = TuryTone.Success)
                                    } else {
                                        // An unknown client still gets a badge: the neutral words, never a raw value.
                                        TuryBadge(
                                            label = session.client.label(Words.lookup),
                                            tone = if (session.client.isKnown) TuryTone.Neutral else TuryTone.Warning,
                                        )
                                    }
                                },
                            )
                            if (!session.current) {
                                TuryButton(
                                    label = Words.text("app.sessions.revoke"),
                                    onPress = { revoke(session.sessionId) },
                                    variant = TuryButtonVariant.DestructiveOutline,
                                    size = TuryButtonSize.Sm,
                                    block = false,
                                    loading = revoking == session.sessionId,
                                    testId = "sessions.revoke",
                                )
                            }
                        }
                    }
                }
                if (data.data.any { !it.current }) {
                    TuryButton(
                        label = Words.text("app.sessions.revokeOthers"),
                        onPress = {
                            scope.launch {
                                notice = try {
                                    revokeOthers.perform(PostCustomerSessionsRevokeOthersBody())
                                    Notice.Success(Words.text("app.sessions.revokedOthers"))
                                } catch (error: MoldaException) {
                                    Notice.Failure(Words.message(error))
                                }
                            }
                        },
                        variant = TuryButtonVariant.Outline,
                        loading = revokeOthersState.status == MutationStatus.Pending,
                        testId = "sessions.revokeOthers",
                    )
                }
            }
            error != null ->
                TuryErrorState(
                    title = Words.text("app.sessions.failed"),
                    description = Words.message(error),
                    retryLabel = Words.text("app.retry"),
                    onRetry = { scope.launch { sessions.refetch() } },
                    testId = "sessions.failed",
                )
            else -> TuryLoader(label = Words.text("app.sessions.loading"), modifier = Modifier.fillMaxWidth().heightIn(min = 240.dp))
        }
    }
}

/** "One-time code · Console · São Paulo, Brasil": the enum values through the app's words, an unknown one as "Other". */
private fun describe(session: Session): String =
    listOf(
        session.method.label(Words.lookup),
        session.client.label(Words.lookup),
        session.location ?: Words.text("app.sessions.unknownLocation"),
    ).joinToString(" · ")
