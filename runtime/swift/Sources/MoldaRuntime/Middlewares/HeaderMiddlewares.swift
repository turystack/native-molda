import Foundation

/// Sends the user's language as `accept-language`, so the API answers messages in it.
///
/// The closure is read on every request, so a language changed in the app's settings applies to
/// the next call. A header the request already has wins; `nil` or blank sends none.
///
///     LocaleMiddleware { "pt-BR" }
///     LocaleMiddleware { await settings.language }
public struct LocaleMiddleware: Middleware {
    private let locale: @Sendable () async -> String?

    public init(_ locale: @escaping @Sendable () async -> String?) {
        self.locale = locale
    }

    public func intercept(_ request: HTTPRequest, next: MiddlewareNext) async throws -> HTTPResponse {
        guard !request.headers.contains("accept-language"),
              let locale = await locale()?.trimmingCharacters(in: .whitespaces), !locale.isEmpty
        else { return try await next(request) }
        var request = request
        request.headers["accept-language"] = locale
        return try await next(request)
    }
}

/// Gives every request an `x-request-id` (a lowercase UUID) when it has none, so a call can be
/// found in the server's logs. Placed before `RetryMiddleware`, a retry keeps the same id.
public struct RequestIdMiddleware: Middleware {
    private let generate: @Sendable () -> String

    public init(generate: @escaping @Sendable () -> String = { UUID().uuidString.lowercased() }) {
        self.generate = generate
    }

    public func intercept(_ request: HTTPRequest, next: MiddlewareNext) async throws -> HTTPResponse {
        guard !request.headers.contains("x-request-id") else { return try await next(request) }
        var request = request
        request.headers["x-request-id"] = generate()
        return try await next(request)
    }
}
