import Foundation

/// Where one file's bytes go: the backend's answer to its `sign-upload` call, a URL that grants one upload for a
/// while. `expiresAt`, when the backend says, lets the uploader sign again before it starts rather than spend an
/// attempt on a refusal.
public struct SignedUpload: Codable, Hashable, Sendable {
    public var url: URL
    public var method: String
    /// Headers the signature covers (`Content-Type`, a checksum…), sent as they are.
    public var headers: [String: String]
    public var expiresAt: Date?

    public init(url: URL, method: String = "PUT", headers: [String: String] = [:], expiresAt: Date? = nil) {
        self.url = url
        self.method = method
        self.headers = headers
        self.expiresAt = expiresAt
    }
}

/// Asks the backend for a fresh signature for the file `id` (its `sign-upload` call again), when the one in hand was
/// refused or is about to expire.
public typealias UploadSigner = @Sendable (_ id: String) async throws -> SignedUpload

/// How one attempt ended.
public enum UploadAttemptOutcome: Hashable, Sendable {
    /// Storage answered: its status, the start of its body (an expired signature says so there), and `Retry-After`.
    case response(status: Int, body: String, retryAfter: Duration?)
    /// No answer: offline, timed out, the connection dropped.
    case noAnswer
    /// The app cancelled it.
    case cancelled
}

/// Why an upload stopped.
public enum UploadFailure: Error, Hashable, Sendable {
    /// No answer, on the last attempt.
    case network
    /// A 5xx (or 408, 429) on the last attempt.
    case server(status: Int)
    /// Storage refused the file itself (a 413 too large, a 404): no attempt changes the answer.
    case rejected(status: Int)
    /// Storage refused a fresh signature, or every re-sign was spent.
    case forbidden(status: Int)
    /// The `sign` closure threw.
    case signing(String)
    /// The file is not there.
    case fileMissing
}

/// What follows the end of an attempt.
public enum UploadDecision: Hashable, Sendable {
    case succeeded
    /// Ask for a fresh signature, then send again at once.
    case resign
    /// Send again after the wait.
    case retry(after: Duration)
    case failed(UploadFailure)
    case cancelled
}

/// One file's state, as the screen shows it (`UPL-4`): its progress while it goes up, and why it stopped.
public enum UploadState: Hashable, Sendable {
    case queued
    /// The bytes going up; a new attempt starts again from 0.
    case uploading(TransferProgress)
    /// Asking the backend for a fresh signature.
    case resigning
    /// Waiting to send again; `at` is when the next attempt may start.
    case waitingToRetry(attempt: Int, at: Date)
    case succeeded
    case failed(UploadFailure)
    case cancelled
}

/// The rules every upload follows, the same on both platforms (`conformance/upload.json`).
public struct UploadPolicy: Hashable, Sendable {
    /// Attempts in all, the first included.
    public var maxAttempts: Int
    /// Fresh signatures in all.
    public var maxResigns: Int
    /// The first wait; each next one doubles.
    public var baseDelay: Duration
    /// No wait is longer, `Retry-After` included.
    public var maxDelay: Duration
    /// A signature expiring sooner than this is renewed before the attempt starts.
    public var expiryMargin: Duration

    public init(
        maxAttempts: Int = 5,
        maxResigns: Int = 3,
        baseDelay: Duration = .seconds(1),
        maxDelay: Duration = .seconds(60),
        expiryMargin: Duration = .seconds(30)
    ) {
        self.maxAttempts = maxAttempts
        self.maxResigns = maxResigns
        self.baseDelay = baseDelay
        self.maxDelay = maxDelay
        self.expiryMargin = expiryMargin
    }

    /// What follows `outcome`, the end of attempt number `attempt` (1 is the first), after `resigns` fresh
    /// signatures; `freshSignature` when that attempt used one fetched right after a refusal.
    public func decide(_ outcome: UploadAttemptOutcome, attempt: Int, resigns: Int, freshSignature: Bool) -> UploadDecision {
        switch outcome {
        case .cancelled:
            return .cancelled
        case .noAnswer:
            return attempt >= maxAttempts ? .failed(.network) : .retry(after: wait(attempt: attempt, retryAfter: nil))
        case let .response(status, body, retryAfter):
            if (200 ..< 300).contains(status) { return .succeeded }
            if Self.refusesSignature(status: status, body: body) {
                return freshSignature || resigns >= maxResigns ? .failed(.forbidden(status: status)) : .resign
            }
            if status == 408 || status == 429 || (500 ..< 600).contains(status) {
                if attempt >= maxAttempts { return .failed(.server(status: status)) }
                let honoured = status == 429 || status == 503 ? retryAfter : nil
                return .retry(after: wait(attempt: attempt, retryAfter: honoured))
            }
            return .failed(.rejected(status: status))
        }
    }

    /// Whether `signed` expires within `expiryMargin` of `now` (or has): sign again before the attempt.
    public func needsResign(_ signed: SignedUpload, now: Date) -> Bool {
        guard let expiresAt = signed.expiresAt else { return false }
        return expiresAt.timeIntervalSince(now) < Self.seconds(expiryMargin)
    }

    /// A 401 or 403, or a 400 that says the signature expired (GCS's `ExpiredToken`).
    static func refusesSignature(status: Int, body: String) -> Bool {
        status == 401 || status == 403 || (status == 400 && body.range(of: "expired", options: .caseInsensitive) != nil)
    }

    private func wait(attempt: Int, retryAfter: Duration?) -> Duration {
        let exponential = baseDelay * (1 << min(max(attempt - 1, 0), 30))
        return min(retryAfter ?? exponential, maxDelay)
    }

    static func seconds(_ duration: Duration) -> TimeInterval {
        let (seconds, attoseconds) = duration.components
        return TimeInterval(seconds) + TimeInterval(attoseconds) / 1e18
    }
}
