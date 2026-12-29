import Foundation

/// One call as `LoggingMiddleware` reports it, with nothing a log should not hold: the path is
/// the template, the query string is never read, and headers and bodies are there only when asked
/// for, sensitive values and query values replaced by `LogRedaction.mask`. Kotlin's `HttpLogRecord` has the same
/// fields.
public struct HTTPLogRecord: Hashable, Sendable {
    /// How the call ended: an answer of any status, no answer, or a cancellation.
    public enum Outcome: String, Hashable, Sendable {
        case response, networkFailure, cancelled
    }

    public var method: String
    /// `HTTPRequest.pathTemplate`, else the path through `LogRedaction.redact(text:)`; never the
    /// request's query.
    public var path: String
    /// `nil` when no answer came.
    public var status: Int?
    public var outcome: Outcome
    public var duration: Duration
    /// `x-request-id` of the request, else of the answer.
    public var requestId: String?
    /// Lowercase names; empty unless `includeHeaders`.
    public var requestHeaders: [String: String]
    public var responseHeaders: [String: String]
    /// A JSON body written back redacted, `[<n> bytes]` for any other; `nil` when empty or
    /// without `includeBodies`.
    public var requestBody: String?
    public var responseBody: String?

    public init(
        method: String,
        path: String,
        status: Int?,
        outcome: Outcome,
        duration: Duration,
        requestId: String?,
        requestHeaders: [String: String] = [:],
        responseHeaders: [String: String] = [:],
        requestBody: String? = nil,
        responseBody: String? = nil
    ) {
        self.method = method
        self.path = path
        self.status = status
        self.outcome = outcome
        self.duration = duration
        self.requestId = requestId
        self.requestHeaders = requestHeaders
        self.responseHeaders = responseHeaders
        self.requestBody = requestBody
        self.responseBody = responseBody
    }

    /// `GET /pets/{petId} 200 12 ms request-id=…`: the record as one log line.
    public var line: String {
        let ending = switch outcome {
        case .response: status.map(String.init) ?? "response"
        case .networkFailure: "network-failure"
        case .cancelled: "cancelled"
        }
        let milliseconds = duration.components.seconds * 1000 + duration.components.attoseconds / 1_000_000_000_000_000
        return "\(method) \(path) \(ending) \(milliseconds) ms" + (requestId.map { " request-id=\($0)" } ?? "")
    }
}

/// The rules `LoggingMiddleware` masks by, shared with Kotlin's `LogRedaction`
/// (`conformance/logging.json`): a key is sensitive when, lowercased and without `-` and `_`, it
/// is one of a few names or contains a word that marks a secret (`code` and `state` too, on the
/// request's side); every other text goes through `redact(text:)`, which masks query values where
/// they stand.
public enum LogRedaction {
    /// Which part of a call a key or a value belongs to: what the app sent, or what came back.
    public enum Side: Sendable {
        case request, response
    }

    /// What a masked value reads.
    public static let mask = "[REDACTED]"

    private static let names: Set<String> = [
        "authorization", "proxyauthorization", "cookie", "setcookie", "apikey", "xapikey", "otp", "pin", "cvv", "cvc",
    ]
    private static let words = [
        "token", "secret", "password", "passwd", "passcode", "credential", "verifier", "assertion",
    ]
    /// OAuth's single-use authorization code and its state: secrets in a request, while in an answer
    /// `code` is the catalogue code an error is matched by.
    private static let requestNames: Set<String> = ["code", "state"]

    /// A key as the rules read it: lowercase, without `-` and `_`.
    public static func normalized(_ key: String) -> String {
        key.lowercased().replacingOccurrences(of: "-", with: "").replacingOccurrences(of: "_", with: "")
    }

    /// Whether the value under `key`, on `side`, is masked; `extra` are the app's own keys, read the
    /// same way.
    public static func isSensitive(key: String, in side: Side, extra: Set<String> = []) -> Bool {
        let normalized = normalized(key)
        return names.contains(normalized) || words.contains { normalized.contains($0) }
            || (side == .request && requestNames.contains(normalized))
            || extra.contains { Self.normalized($0) == normalized }
    }

    /// `text` with every query value masked (`?code=[REDACTED]&state=[REDACTED]`). The same pattern
    /// as Kotlin's `redactText`.
    public static func redact(text: String) -> String {
        text.replacing(#/\?[^\s#"'<>]*/#) { match in
            "?" + match.output.dropFirst().split(separator: "&", omittingEmptySubsequences: false).map { pair in
                guard let equals = pair.firstIndex(of: "="), pair.index(after: equals) < pair.endIndex else { return String(pair) }
                return String(pair[..<equals]) + "=" + mask
            }.joined(separator: "&")
        }
    }

    /// `value` with every sensitive key's value (on `side`) replaced by `mask` and every other
    /// string written through `redact(text:)`, at any depth.
    public static func redact(json value: JSONValue, in side: Side, extra: Set<String> = []) -> JSONValue {
        switch value {
        case .object(let fields):
            return .object(fields.reduce(into: [:]) { result, field in
                result[field.key] = isSensitive(key: field.key, in: side, extra: extra)
                    ? .string(mask)
                    : redact(json: field.value, in: side, extra: extra)
            })
        case .array(let items):
            return .array(items.map { redact(json: $0, in: side, extra: extra) })
        case .string(let text):
            return .string(redact(text: text))
        default:
            return value
        }
    }
}

/// Hands `log` one `HTTPLogRecord` per call (placed before `RetryMiddleware`: one per call; after
/// it: one per attempt), once the answer or the failure is known, and passes both on unchanged.
/// Headers (`includeHeaders`) and bodies (`includeBodies`) are off by default; when on, every
/// sensitive value is masked (`LogRedaction`), `redactedKeys` included. `now` is a monotonic clock.
///
///     LoggingMiddleware { record in logger.info("\(record.line, privacy: .public)") }
public struct LoggingMiddleware: Middleware {
    private let includeHeaders: Bool
    private let includeBodies: Bool
    private let redactedKeys: Set<String>
    private let now: @Sendable () -> ContinuousClock.Instant
    private let log: @Sendable (HTTPLogRecord) -> Void

    public init(
        includeHeaders: Bool = false,
        includeBodies: Bool = false,
        redactedKeys: Set<String> = [],
        now: @escaping @Sendable () -> ContinuousClock.Instant = { ContinuousClock.now },
        log: @escaping @Sendable (HTTPLogRecord) -> Void
    ) {
        self.includeHeaders = includeHeaders
        self.includeBodies = includeBodies
        self.redactedKeys = redactedKeys
        self.now = now
        self.log = log
    }

    public func intercept(_ request: HTTPRequest, next: MiddlewareNext) async throws -> HTTPResponse {
        let started = now()
        let response: HTTPResponse
        do {
            response = try await next(request)
        } catch {
            let cancelled = Task.isCancelled || { if case .cancelled = MoldaError(error) { true } else { false } }()
            log(record(request, nil, cancelled ? .cancelled : .networkFailure, started.duration(to: now())))
            throw error
        }
        log(record(request, response, .response, started.duration(to: now())))
        return response
    }

    private func record(
        _ request: HTTPRequest,
        _ response: HTTPResponse?,
        _ outcome: HTTPLogRecord.Outcome,
        _ duration: Duration
    ) -> HTTPLogRecord {
        HTTPLogRecord(
            method: request.method.rawValue,
            path: request.pathTemplate ?? LogRedaction.redact(text: request.path),
            status: response?.status,
            outcome: outcome,
            duration: duration,
            requestId: request.headers["x-request-id"] ?? response?.headers["x-request-id"],
            requestHeaders: includeHeaders ? headers(request.headers, side: .request) : [:],
            responseHeaders: includeHeaders ? response.map { headers($0.headers, side: .response) } ?? [:] : [:],
            requestBody: includeBodies ? request.body.flatMap { body($0, contentType: request.headers["content-type"], side: .request) } : nil,
            responseBody: includeBodies ? response.flatMap { body($0.body, contentType: $0.headers["content-type"], side: .response) } : nil
        )
    }

    private func headers(_ headers: HTTPHeaders, side: LogRedaction.Side) -> [String: String] {
        headers.reduce(into: [:]) { result, entry in
            let sensitive = LogRedaction.isSensitive(key: entry.name, in: side, extra: redactedKeys)
            result[entry.name.lowercased()] = sensitive ? LogRedaction.mask : LogRedaction.redact(text: entry.value)
        }
    }

    private func body(_ data: Data, contentType: String?, side: LogRedaction.Side) -> String? {
        guard !data.isEmpty else { return nil }
        if contentType?.lowercased().contains("json") == true,
           let value = try? MoldaJSON.decoder().decode(JSONValue.self, from: data),
           let written = try? Self.encoder.encode(LogRedaction.redact(json: value, in: side, extra: redactedKeys)) {
            return String(decoding: written, as: UTF8.self)
        }
        return "[\(data.count) bytes]"
    }

    private static var encoder: JSONEncoder {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return encoder
    }
}
