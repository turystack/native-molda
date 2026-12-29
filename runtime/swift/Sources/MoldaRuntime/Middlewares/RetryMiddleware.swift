import Foundation

/// Sends a request once more when the first try failed for a reason a second try can fix.
///
/// Only a request that may be sent twice is retried: GET, HEAD, OPTIONS, PUT and DELETE, or a POST
/// or PATCH whose `isIdempotent` says so (one carrying an idempotency key). It retries once, on:
///
/// - no answer at all (offline, timed out), but never a cancellation;
/// - a 5xx, a 408 or a 429.
///
/// It waits `Retry-After` when the answer has one (an unreadable one counts as none), and `delay`
/// (1000 ms) when not. A `Retry-After` longer than `maximumRetryAfter` (5 seconds) is not waited
/// for: the answer goes back as it is, so the app can say "try again in a minute".
public struct RetryMiddleware: Middleware {
    public let delay: Duration
    public let maximumRetryAfter: Duration
    private let sleep: @Sendable (Duration) async throws -> Void
    private let now: @Sendable () -> Date

    public init(
        delay: Duration = .milliseconds(1000),
        maximumRetryAfter: Duration = .seconds(5),
        sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) },
        now: @escaping @Sendable () -> Date = { Date() }
    ) {
        self.delay = delay
        self.maximumRetryAfter = maximumRetryAfter
        self.sleep = sleep
        self.now = now
    }

    /// How an attempt ended, as `retryWait` judges it.
    public enum Outcome: Sendable {
        /// No answer: offline, timed out.
        case networkFailure
        /// The task was cancelled.
        case cancelled
        /// An answer, of any status.
        case response(HTTPResponse)
    }

    /// How long to wait before sending `request` again after `attempt` (1 for the first) ended in
    /// `outcome`, or `nil` when it is not sent again.
    public func retryWait(for request: HTTPRequest, after outcome: Outcome, attempt: Int, now: Date) -> Duration? {
        guard request.isIdempotent, attempt == 1 else { return nil }
        switch outcome {
        case .cancelled:
            return nil
        case .networkFailure:
            return delay
        case .response(let response):
            guard Self.isRetryable(status: response.status) else { return nil }
            let wait = response.retryAfter(now: now) ?? delay
            return wait <= maximumRetryAfter ? wait : nil
        }
    }

    public func intercept(_ request: HTTPRequest, next: MiddlewareNext) async throws -> HTTPResponse {
        guard request.isIdempotent else { return try await next(request) }

        let response: HTTPResponse
        do {
            response = try await next(request)
        } catch {
            guard Self.isNetworkFailure(error), !Task.isCancelled,
                  let wait = retryWait(for: request, after: .networkFailure, attempt: 1, now: now())
            else { throw error }
            try await sleep(wait)
            return try await next(request)
        }

        guard let wait = retryWait(for: request, after: .response(response), attempt: 1, now: now()) else { return response }
        try await sleep(wait)
        return try await next(request)
    }

    /// Whether a status is worth a second try: a 5xx, a 408 (timeout) or a 429 (too many requests).
    public static func isRetryable(status: Int) -> Bool {
        (500..<600).contains(status) || status == 408 || status == 429
    }

    /// Whether `error` means no answer came: anything the transport throws, except a
    /// cancellation and the runtime's own non-network errors.
    private static func isNetworkFailure(_ error: any Error) -> Bool {
        switch MoldaError(error) {
        case .network: true
        default: false
        }
    }
}
