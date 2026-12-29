import CustomerApi
import MoldaQuery
import MoldaRuntime
import NativeUI
import SwiftUI

/// The password change and the contact verification: two writes, each checked before it is sent and each
/// failure read through its `<Operation>ErrorCode`.
struct SecurityScreen: View {
    let model: AppModel

    var body: some View {
        TuryPage(title: Words.text("app.tab.security"), testId: "security.page") {
            VStack(alignment: .leading, spacing: TurySpacing.xl) {
                PasswordSection(model: model)
                VerificationSection(model: model)
            }
        }
        // Any scroll puts the keyboard away, so the form under it can be read.
        .scrollDismissesKeyboard(.immediately)
    }
}

struct PasswordSection: View {
    @State private var change: Mutation<PostCustomerProfileChangePasswordBody, Void>
    @State private var currentPassword = ""
    @State private var newPassword = ""
    @State private var issues: [ValidationIssue] = []
    @State private var serverErrors: [FieldError] = []
    @State private var notice: Notice?

    init(model: AppModel) {
        _change = State(initialValue: model.queryClient.mutation(model.api.password.postCustomerProfileChangePasswordMutation()))
    }

    var body: some View {
        TuryCard(testId: "password.card") {
            VStack(alignment: .leading, spacing: TurySpacing.md) {
                TuryCardHeader(title: Words.text("app.password.title"), description: Words.text("app.password.description"))
                if let notice {
                    NoticeView(notice: notice, testId: "password.notice")
                }
                TuryPasswordInput(
                    label: Words.text("app.password.current"),
                    value: $currentPassword,
                    error: Words.fieldMessage("current_password", issues: issues, serverErrors: serverErrors),
                    testId: "password.current"
                )
                TuryPasswordInput(
                    label: Words.text("app.password.new"),
                    value: $newPassword,
                    error: Words.fieldMessage("password", issues: issues, serverErrors: serverErrors),
                    required: true,
                    testId: "password.new"
                )
                TuryButton(label: Words.text("app.password.submit"), loading: change.state.isPending, testId: "password.submit") {
                    submit()
                }
            }
        }
    }

    private func submit() {
        notice = nil
        serverErrors = []
        let body = PostCustomerProfileChangePasswordBody(
            currentPassword: currentPassword.isEmpty ? nil : currentPassword,
            password: newPassword
        )
        let result = Validation.safeParse(body)
        issues = result.issues
        guard result.isSuccess else { return }
        Task {
            do throws(MoldaError) {
                try await change.perform(body)
                currentPassword = ""
                newPassword = ""
                notice = .success(Words.text("app.password.changed"))
            } catch {
                serverErrors = error.apiError?.fieldErrors ?? []
                switch PostCustomerProfileChangePasswordErrorCode(error) {
                case .some(let code) where code.isKnown:
                    // The catalogue code in the app's words, the server's own sentence under it.
                    notice = .failure(code.label(Words.lookup), detail: error.apiError?.message)
                default:
                    notice = .failure(Words.message(for: error))
                }
            }
        }
    }
}

struct VerificationSection: View {
    @State private var send: Mutation<PostCustomerProfileSendVerificationCodeBody, PostCustomerProfileSendVerificationCodeResponse>
    @State private var verify: Mutation<PostCustomerProfileVerifyContactBody, Profile>
    @State private var channelId = OtpChannel.email.option.id
    @State private var code = ""
    @State private var issues: [ValidationIssue] = []
    @State private var notice: Notice?

    init(model: AppModel) {
        _send = State(initialValue: model.queryClient.mutation(model.api.verification.postCustomerProfileSendVerificationCodeMutation()))
        // A verified contact changes the profile: refetch its reads, not the generated `verification` default.
        _verify = State(initialValue: model.queryClient.mutation(
            model.api.verification.postCustomerProfileVerifyContactMutation(),
            invalidates: [QueryKey("profile")]
        ))
    }

    private var channel: OtpChannel { OtpChannel(optionId: channelId) ?? .email }

    var body: some View {
        TuryCard(testId: "verification.card") {
            VStack(alignment: .leading, spacing: TurySpacing.md) {
                TuryCardHeader(title: Words.text("app.verification.title"), description: Words.text("app.verification.description"))
                if let notice {
                    NoticeView(notice: notice, testId: "verification.notice")
                }
                TurySegmentedControl(
                    value: $channelId,
                    options: OtpChannel.options.map { TurySegmentOption(id: $0.id, label: $0.label(Words.lookup)) },
                    label: Words.text("app.verification.channel"),
                    testId: "verification.channel"
                )
                TuryButton(label: Words.text("app.verification.send"), variant: .outline, loading: send.state.isPending, testId: "verification.send") {
                    Task {
                        notice = nil
                        do throws(MoldaError) {
                            try await send.perform(PostCustomerProfileSendVerificationCodeBody(channel: channel))
                            notice = .success(Words.text("app.verification.sent"))
                        } catch {
                            let code = PostCustomerProfileSendVerificationCodeErrorCode(error)
                            notice = .failure(code.map { $0.isKnown ? $0.label(Words.lookup) : Words.message(for: error) } ?? Words.message(for: error))
                        }
                    }
                }
                TuryOtpInput(
                    label: Words.text("app.verification.code"),
                    value: $code,
                    error: Words.fieldMessage("code", issues: issues, serverErrors: []),
                    testId: "verification.code"
                )
                TuryButton(label: Words.text("app.verification.verify"), loading: verify.state.isPending, testId: "verification.verify") {
                    submit()
                }
            }
        }
    }

    private func submit() {
        notice = nil
        let body = PostCustomerProfileVerifyContactBody(channel: channel, code: code)
        let result = Validation.safeParse(body)
        issues = result.issues
        guard result.isSuccess else { return }
        Task {
            do throws(MoldaError) {
                try await verify.perform(body)
                code = ""
                notice = .success(Words.text("app.verification.verified"))
            } catch {
                let errorCode = PostCustomerProfileVerifyContactErrorCode(error)
                notice = .failure(errorCode.map { $0.isKnown ? $0.label(Words.lookup) : Words.message(for: error) } ?? Words.message(for: error))
            }
        }
    }
}
