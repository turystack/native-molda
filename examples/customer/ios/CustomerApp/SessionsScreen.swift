import CustomerApi
import MoldaQuery
import MoldaRuntime
import NativeUI
import SwiftUI

/// Where the person is signed in (`getCustomerSessionsQuery`), and signing one session or every other one out
/// (`deleteCustomerSessionsSessionIdMutation`, `postCustomerSessionsRevokeOthersMutation`). Both writes refetch
/// the `session` reads by their generated default, so the list redraws from the server's answer.
struct SessionsScreen: View {
    let model: AppModel
    @State private var sessions: Query<GetCustomerSessionsResponse>
    @State private var revokeOthers: Mutation<PostCustomerSessionsRevokeOthersBody, PostCustomerSessionsRevokeOthersResponse>
    @State private var revoking: UUID?
    @State private var notice: Notice?

    init(model: AppModel) {
        self.model = model
        _sessions = State(initialValue: model.queryClient.query(model.api.session.getCustomerSessionsQuery()))
        _revokeOthers = State(initialValue: model.queryClient.mutation(model.api.session.postCustomerSessionsRevokeOthersMutation()))
    }

    var body: some View {
        TuryPage(title: Words.text("app.sessions.title"), onRefresh: { await sessions.refetch() }, testId: "sessions.page") {
            content
        }
        // Any scroll puts the keyboard away, so the form under it can be read.
        .scrollDismissesKeyboard(.immediately)
        .task { await sessions.observe() }
    }

    @ViewBuilder private var content: some View {
        let state = sessions.state
        if let data = state.data {
            list(data.data)
        } else if let error = state.error {
            TuryErrorState(
                title: Words.text("app.sessions.failed"),
                description: Words.message(for: error),
                retryLabel: Words.text("app.retry"),
                onRetry: { Task { await sessions.refetch() } },
                testId: "sessions.failed"
            )
        } else {
            TuryLoader(label: Words.text("app.sessions.loading"))
                .frame(maxWidth: .infinity, minHeight: 240)
        }
    }

    private func list(_ items: [Session]) -> some View {
        VStack(alignment: .leading, spacing: TurySpacing.md) {
            if let notice {
                NoticeView(notice: notice, testId: "sessions.notice")
            }
            ForEach(items, id: \.sessionId) { session in
                TuryCard(testId: "sessions.card") {
                    VStack(alignment: .leading, spacing: TurySpacing.sm) {
                        TuryListRow(
                            title: session.device ?? Words.text("app.sessions.unknownDevice"),
                            description: describe(session),
                            testId: "sessions.row",
                            rightSection: {
                                if session.current {
                                    TuryBadge(label: Words.text("app.sessions.current"), tone: .success)
                                } else {
                                    // An unknown client still gets a badge: the neutral words, never a raw value.
                                    TuryBadge(label: session.client.label(Words.lookup), tone: session.client.isKnown ? .neutral : .warning)
                                }
                            }
                        )
                        if !session.current {
                            TuryButton(
                                label: Words.text("app.sessions.revoke"),
                                variant: .destructiveOutline,
                                size: .sm,
                                block: false,
                                loading: revoking == session.sessionId,
                                testId: "sessions.revoke"
                            ) {
                                revoke(session.sessionId)
                            }
                        }
                    }
                }
            }
            if items.contains(where: { !$0.current }) {
                TuryButton(
                    label: Words.text("app.sessions.revokeOthers"),
                    variant: .outline,
                    loading: revokeOthers.state.isPending,
                    testId: "sessions.revokeOthers"
                ) {
                    Task {
                        do throws(MoldaError) {
                            try await revokeOthers.perform(PostCustomerSessionsRevokeOthersBody())
                            notice = .success(Words.text("app.sessions.revokedOthers"))
                        } catch {
                            notice = .failure(Words.message(for: error))
                        }
                    }
                }
            }
        }
    }

    /// "One-time code · Console · São Paulo, Brasil": the enum values through the app's words, an unknown one
    /// as "Other".
    private func describe(_ session: Session) -> String {
        [
            session.method.label(Words.lookup),
            session.client.label(Words.lookup),
            session.location ?? Words.text("app.sessions.unknownLocation"),
        ].joined(separator: " · ")
    }

    private func revoke(_ sessionId: UUID) {
        notice = nil
        revoking = sessionId
        // A write per session: the helper takes the path parameter, the input is Void.
        let mutation = model.queryClient.mutation(model.api.session.deleteCustomerSessionsSessionIdMutation(sessionId: sessionId))
        Task {
            defer { revoking = nil }
            do throws(MoldaError) {
                try await mutation.perform(())
            } catch {
                let code = DeleteCustomerSessionsSessionIdErrorCode(error)
                notice = .failure(code.map { $0.isKnown ? $0.label(Words.lookup) : Words.message(for: error) } ?? Words.message(for: error))
            }
        }
    }
}
