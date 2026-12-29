import Foundation
import MoldaRuntime

/// Whether a failed fetch is tried again, and after how long.
///
/// `runtime` (the default) is the web's `shouldRetry` with the runtime's own rule, the one
/// `RetryMiddleware` follows (`conformance/retry.json`): one more attempt, only when it can
/// answer differently, which is no answer at all, a 5xx, a 408 or a 429; it waits the answer's
/// `Retry-After`, or 1000 ms, and a `Retry-After` over 5 seconds is not waited for. A decoding
/// failure, a validation, any other 4xx (a session that ended among them) and a cancellation
/// answer the same the second time. An app whose client already has `RetryMiddleware` uses
/// `never`, or a read is tried four times.
public struct QueryRetry: Sendable {
    private let decide: @Sendable (_ error: MoldaError, _ failures: Int) -> Duration?

    /// `decide(error, failures)` is the wait before the next attempt, or `nil` for none;
    /// `failures` counts the attempts that failed so far, this one included.
    public init(_ decide: @escaping @Sendable (_ error: MoldaError, _ failures: Int) -> Duration?) {
        self.decide = decide
    }

    /// How long to wait before trying again after the `failures`-th failure, or `nil`.
    public func wait(after error: MoldaError, failures: Int) -> Duration? {
        decide(error, failures)
    }

    public static let runtime = QueryRetry { error, failures in
        guard failures == 1 else { return nil }
        switch error {
        case .network:
            return delay
        case .api(let apiError):
            guard RetryMiddleware.isRetryable(status: apiError.status) else { return nil }
            let wait = apiError.retryAfter ?? delay
            return wait <= maximumRetryAfter ? wait : nil
        case .decoding, .validation, .cancelled:
            return nil
        }
    }

    public static let never = QueryRetry { _, _ in nil }

    /// The wait when the answer names none, as `RetryMiddleware`'s.
    public static let delay: Duration = .milliseconds(1000)
    /// The longest `Retry-After` still waited for, as `RetryMiddleware`'s.
    public static let maximumRetryAfter: Duration = .seconds(5)
}
