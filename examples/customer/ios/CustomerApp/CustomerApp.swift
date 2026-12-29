import CustomerApi
import MoldaQuery
import MoldaRuntime
import NativeUI
import SwiftUI

/// The customer app: three tabs over the client Molda generated from `openapi/customer.json`.
///
/// Sign-in is out of scope: the Design mock (`serveContract`) answers as a signed-in person. When a read or a
/// write ends the session (`access.unauthorized`), the `QueryClient` calls `sessionExpired` once and the app
/// shows the signed-out screen.
@main
struct CustomerApp: App {
    @State private var model = AppModel(configuration: .fromEnvironment())

    var body: some Scene {
        WindowGroup {
            TuryProvider {
                RootView(model: model)
            }
        }
    }
}

/// Where the app finds its API, read from the launch environment so a UI test points it at the mock it started.
struct AppConfiguration {
    var baseURL: URL
    /// Rewrites the sessions answer as a newer server would send it (values this build does not know).
    var simulatesNewerServer: Bool

    static func fromEnvironment(_ environment: [String: String] = ProcessInfo.processInfo.environment) -> AppConfiguration {
        let address = environment["MOLDA_EXAMPLE_API_URL"] ?? "http://127.0.0.1:4517"
        return AppConfiguration(
            baseURL: URL(string: address)!,
            simulatesNewerServer: environment["MOLDA_EXAMPLE_NEWER_SERVER"] == "1"
        )
    }
}

/// The app's one client and one cache. The `QueryClient` is the app's, never the generated code's.
@MainActor @Observable
final class AppModel {
    let api: AcmeCustomerApi
    @ObservationIgnored private(set) var queryClient: QueryClient!
    private(set) var isSignedOut = false

    init(configuration: AppConfiguration) {
        var middlewares: [any Middleware] = [LocaleMiddleware { "en" }]
        if configuration.simulatesNewerServer {
            middlewares.append(NewerServerMiddleware())
        }
        // No RetryMiddleware: the QueryClient's QueryRetry.runtime already retries reads.
        api = AcmeCustomerApi(configuration: ClientConfiguration(baseURL: configuration.baseURL, middlewares: middlewares))
        queryClient = QueryClient(sessionExpired: { [weak self] in self?.isSignedOut = true })
    }

    /// Back from the signed-out screen: the cache is emptied, then every read is asked again.
    func signInAgain() {
        queryClient.clear()
        isSignedOut = false
        queryClient.invalidate(QueryKey())
    }
}

struct RootView: View {
    let model: AppModel
    @State private var tab = "profile"

    var body: some View {
        if model.isSignedOut {
            SignedOutScreen(model: model)
        } else {
            TuryLayout(value: $tab, testId: "app.layout") {
                TuryLayout.Tab(id: "profile", label: Words.text("app.tab.profile"), icon: .user, testId: "tab.profile") {
                    ProfileScreen(model: model)
                }
                TuryLayout.Tab(id: "sessions", label: Words.text("app.tab.sessions"), icon: .history, testId: "tab.sessions") {
                    SessionsScreen(model: model)
                }
                TuryLayout.Tab(id: "security", label: Words.text("app.tab.security"), icon: .lock, testId: "tab.security") {
                    SecurityScreen(model: model)
                }
            }
        }
    }
}

struct SignedOutScreen: View {
    let model: AppModel

    var body: some View {
        TuryPage(title: Words.text("app.signedOut.title"), testId: "signedOut.page") {
            VStack(spacing: TurySpacing.lg) {
                TuryEmptyState(
                    icon: .logout,
                    title: Words.text("app.signedOut.title"),
                    description: Words.text("app.signedOut.description"),
                    testId: "signedOut.state"
                )
                TuryButton(label: Words.text("app.signedOut.action"), testId: "signedOut.signIn") {
                    model.signInAgain()
                }
            }
        }
    }
}
