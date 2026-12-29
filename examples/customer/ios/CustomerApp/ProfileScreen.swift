import CustomerApi
import MoldaQuery
import MoldaRuntime
import NativeUI
import SwiftUI

/// The profile: a read (`getCustomerProfileQuery`) and an edit (`patchCustomerProfileMutation`), checked with
/// `Validation.safeParse` first, each issue under its field.
struct ProfileScreen: View {
    let model: AppModel
    @State private var profile: Query<Profile>
    @State private var save: Mutation<PatchCustomerProfileBody, Profile>

    @State private var name = ""
    @State private var phone = ""
    @State private var localeId: String?
    @State private var filledFrom: Profile?
    @State private var issues: [ValidationIssue] = []
    @State private var serverErrors: [FieldError] = []
    @State private var notice: Notice?

    init(model: AppModel) {
        self.model = model
        _profile = State(initialValue: model.queryClient.query(model.api.profile.getCustomerProfileQuery()))
        // The generated default refetches the `profile` reads once the change lands.
        _save = State(initialValue: model.queryClient.mutation(model.api.profile.patchCustomerProfileMutation()))
    }

    var body: some View {
        TuryPage(title: Words.text("app.profile.title"), onRefresh: { await profile.refetch() }, testId: "profile.page") {
            content
        }
        // Any scroll puts the keyboard away, so the form under it can be read.
        .scrollDismissesKeyboard(.immediately)
        .task { await profile.observe() }
        .onChange(of: profile.state.data, initial: true) { _, data in fill(from: data) }
    }

    @ViewBuilder private var content: some View {
        let state = profile.state
        if let data = state.data {
            form(data)
        } else if let error = state.error {
            TuryErrorState(
                title: Words.text("app.profile.failed"),
                description: Words.message(for: error),
                retryLabel: Words.text("app.retry"),
                onRetry: { Task { await profile.refetch() } },
                testId: "profile.failed"
            )
        } else {
            TuryLoader(label: Words.text("app.profile.loading"))
                .frame(maxWidth: .infinity, minHeight: 240)
        }
    }

    private func form(_ data: Profile) -> some View {
        let user = data.user
        // The value the server holds, as the enum: a language this build does not know is still drawn, last.
        let current = PatchCustomerProfileBodyLocale(optionId: user.locale)
        let localeOptions = PatchCustomerProfileBodyLocale.options(including: current)
            .map { TurySelectOption(id: $0.id, label: $0.label(Words.lookup)) }

        return VStack(alignment: .leading, spacing: TurySpacing.lg) {
            if let notice {
                NoticeView(notice: notice, testId: "profile.notice")
            }
            TuryCard(testId: "profile.summary") {
                TuryListRow(
                    title: user.email,
                    description: Words.text("app.profile.email"),
                    testId: "profile.email",
                    rightSection: {
                        TuryBadge(
                            label: Words.text(user.emailVerified ? "app.profile.verified" : "app.profile.notVerified"),
                            tone: user.emailVerified ? .success : .warning
                        )
                    }
                )
                TuryListRow(
                    title: user.phone ?? "—",
                    description: Words.text("app.profile.phone"),
                    testId: "profile.phoneSummary",
                    rightSection: {
                        TuryBadge(
                            label: Words.text(user.phoneVerified ? "app.profile.verified" : "app.profile.notVerified"),
                            tone: user.phoneVerified ? .success : .warning
                        )
                    }
                )
            }
            TuryInput(
                label: Words.text("app.profile.name"),
                value: $name,
                error: Words.fieldMessage("name", issues: issues, serverErrors: serverErrors),
                required: true,
                autocapitalize: .words,
                testId: "profile.name"
            )
            TuryInput(
                label: Words.text("app.profile.phone"),
                value: $phone,
                description: Words.text("app.profile.phoneHint"),
                error: Words.fieldMessage("phone", issues: issues, serverErrors: serverErrors),
                keyboard: .phone,
                testId: "profile.phone"
            )
            TurySelect(
                label: Words.text("app.profile.locale"),
                value: $localeId,
                options: localeOptions,
                error: Words.fieldMessage("locale", issues: issues, serverErrors: serverErrors),
                testId: "profile.locale"
            )
            TuryButton(
                label: Words.text("app.profile.save"),
                loading: save.state.isPending,
                testId: "profile.save"
            ) {
                submit()
            }
        }
    }

    private func fill(from data: Profile?) {
        guard let data, filledFrom != data else { return }
        filledFrom = data
        name = data.user.name
        phone = data.user.phone ?? ""
        localeId = data.user.locale
    }

    private func submit() {
        notice = nil
        serverErrors = []
        let trimmedPhone = phone.trimmingCharacters(in: .whitespaces)
        let body = PatchCustomerProfileBody(
            locale: localeId.flatMap { PatchCustomerProfileBodyLocale(optionId: $0) },
            name: name,
            phone: trimmedPhone.isEmpty ? .null : .value(trimmedPhone)
        )
        let result = Validation.safeParse(body)
        issues = result.issues
        guard result.isSuccess else { return }
        Task {
            do throws(MoldaError) {
                try await save.perform(body)
                notice = .success(Words.text("app.profile.saved"))
            } catch {
                serverErrors = error.apiError?.fieldErrors ?? []
                let code = PatchCustomerProfileErrorCode(error)
                notice = .failure(code.map { $0.isKnown ? $0.label(Words.lookup) : Words.message(for: error) } ?? Words.message(for: error))
            }
        }
    }
}

/// A line over a form: what the last write did.
enum Notice: Equatable {
    case success(String)
    case failure(String, detail: String? = nil)
}

struct NoticeView: View {
    let notice: Notice
    let testId: String

    var body: some View {
        switch notice {
        case .success(let title):
            TuryAlert(tone: .success, icon: .success, title: title, testId: testId)
        case .failure(let title, let detail):
            TuryAlert(tone: .destructive, icon: .error, title: title, description: detail, testId: testId)
        }
    }
}
