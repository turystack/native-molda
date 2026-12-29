import Foundation

/// Where `BearerAuthMiddleware` gets the access token, and a new one when the API refuses it.
/// The app's session store implements it, usually as an actor holding the tokens.
///
///     actor Session: BearerTokenProvider {
///         private var tokens: Tokens?
///         func token() async -> String? { tokens?.access }
///         func refreshToken() async throws -> String? {
///             tokens = try await auth.refresh(tokens?.refresh)
///             return tokens?.access
///         }
///     }
public protocol BearerTokenProvider: Sendable {
    /// The token to send now; `nil` sends the request without one.
    func token() async -> String?

    /// A new token after a 401; `nil` when there is none to get (signed out). It may throw: the
    /// request then fails with its original 401.
    func refreshToken() async throws -> String?
}

/// Sends `authorization: Bearer <token>` and, when the answer is a 401, refreshes the token once
/// and sends the request once more.
///
/// The refresh is single-flight: requests that hit a 401 together wait on the same refresh, so
/// five calls failing at once make one refresh and five retries. A request whose token was already
/// replaced while it was out is retried with the new one, with no refresh of its own. If the
/// refresh fails, or the retry is a 401 too, the request ends with its original 401. A request
/// that already has an `authorization` header goes through untouched.
public struct BearerAuthMiddleware: Middleware {
    private let coordinator: BearerRefreshCoordinator

    public init(provider: some BearerTokenProvider) {
        self.coordinator = BearerRefreshCoordinator(provider: provider)
    }

    /// The same, from two closures instead of a provider type.
    public init(
        token: @escaping @Sendable () async -> String?,
        refresh: @escaping @Sendable () async throws -> String?
    ) {
        self.init(provider: ClosureTokenProvider(readToken: token, refresh: refresh))
    }

    public func intercept(_ request: HTTPRequest, next: MiddlewareNext) async throws -> HTTPResponse {
        guard !request.headers.contains("authorization") else { return try await next(request) }

        let token = await coordinator.provider.token()
        var authorized = request
        if let token { authorized.headers["authorization"] = "Bearer \(token)" }
        let response = try await next(authorized)
        guard response.status == 401 else { return response }

        let refreshedToken: String?
        do {
            refreshedToken = try await coordinator.refreshed(replacing: token)
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            return response
        }
        guard let refreshedToken else { return response }
        authorized.headers["authorization"] = "Bearer \(refreshedToken)"
        let retried = try await next(authorized)
        return retried.status == 401 ? response : retried
    }
}

/// Keeps one refresh in flight at a time and remembers the token it brought, so concurrent 401s
/// share it.
actor BearerRefreshCoordinator {
    let provider: any BearerTokenProvider
    private var refreshing: Task<String?, any Error>?
    private var staleToken: String?
    private var latestRefreshedToken: String?

    init(provider: any BearerTokenProvider) {
        self.provider = provider
    }

    /// A token to retry with after `usedToken` got a 401: the one a refresh in flight brings, the
    /// one a refresh already brought in place of `usedToken`, else a new refresh. A token that no
    /// refresh replaced is another session's (signed out and in again): it gets a refresh of its own.
    func refreshed(replacing usedToken: String?) async throws -> String? {
        if let refreshing {
            return try await refreshing.value
        }
        if let latestRefreshedToken, let usedToken, usedToken == staleToken {
            return latestRefreshedToken
        }
        let provider = provider
        let task = Task { try await provider.refreshToken() }
        refreshing = task
        defer { refreshing = nil }
        let token = try await task.value
        staleToken = usedToken
        latestRefreshedToken = token
        return token
    }
}

private struct ClosureTokenProvider: BearerTokenProvider {
    let readToken: @Sendable () async -> String?
    let refresh: @Sendable () async throws -> String?

    func token() async -> String? { await readToken() }
    func refreshToken() async throws -> String? { try await refresh() }
}
