import Foundation

/// A member of the body the API refused, from the `errors` of a Turystack error body:
/// `{ "path": "owner.email", "code": "invalid_format", "message": "Invalid email" }`.
public struct FieldError: Hashable, Sendable, Decodable {
    /// The member, dotted as the API writes it: `owner.email`, `pets.0.name`.
    public var path: String
    public var code: String
    public var message: String

    public init(path: String, code: String, message: String) {
        self.path = path
        self.code = code
        self.message = message
    }

    /// The path split at its dots: `["owner", "email"]`, comparable to a `ValidationIssue.path`.
    public var pathComponents: [String] {
        path.isEmpty ? [] : path.split(separator: ".", omittingEmptySubsequences: false).map(String.init)
    }

    private enum CodingKeys: String, CodingKey {
        case path, code, message
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        // Some servers send the path as an array; both read as the dotted form.
        if let components = try? container.decode([JSONValue].self, forKey: .path) {
            path = components.map { $0.stringValue ?? $0.integerValue.map(String.init) ?? "" }.joined(separator: ".")
        } else {
            path = try container.decodeIfPresent(String.self, forKey: .path) ?? ""
        }
        code = try container.decodeIfPresent(String.self, forKey: .code) ?? ValidationIssue.Code.custom
        message = try container.decodeIfPresent(String.self, forKey: .message) ?? ""
    }
}

/// An answer outside the operation's success statuses, read from the Turystack error body
/// `{ status_code, code, message, errors?, ...metadata }`.
///
/// `code` is the catalogue code (`pet.sold`, `iam.unauthorized`) an app branches on; `message` is
/// for people. A body that is not the Turystack shape (a proxy's HTML page) still makes an
/// `ApiError`: no `code`, and `HTTP <status>` as `message`, the same on every device and on Kotlin.
public struct ApiError: Error, Hashable, Sendable, LocalizedError {
    /// The HTTP status of the answer.
    public var status: Int
    /// The catalogue code, when the body has one.
    public var code: String?
    public var message: String
    /// The members the API refused, from `errors`.
    public var fieldErrors: [FieldError]
    /// Every other member of the body: `resource_id`, `limit`.
    public var metadata: [String: JSONValue]
    /// How long the server asks to wait, from `Retry-After`.
    public var retryAfter: Duration?

    public init(
        status: Int,
        code: String? = nil,
        message: String,
        fieldErrors: [FieldError] = [],
        metadata: [String: JSONValue] = [:],
        retryAfter: Duration? = nil
    ) {
        self.status = status
        self.code = code
        self.message = message
        self.fieldErrors = fieldErrors
        self.metadata = metadata
        self.retryAfter = retryAfter
    }

    /// The error a response carries, whatever its body holds.
    public init(response: HTTPResponse, now: Date = Date()) {
        var members = (try? JSONDecoder().decode([String: JSONValue].self, from: response.body)) ?? [:]
        let code = members.removeValue(forKey: "code")?.stringValue
        let message = members.removeValue(forKey: "message")?.stringValue
        members.removeValue(forKey: "status_code")
        var fieldErrors: [FieldError] = []
        if let errors = members.removeValue(forKey: "errors")?.arrayValue {
            // One entry that is not a field error does not cost the others.
            fieldErrors = errors.compactMap { try? $0.decode(as: FieldError.self) }
        }
        self.init(
            status: response.status,
            code: code,
            message: message ?? "HTTP \(response.status)",
            fieldErrors: fieldErrors,
            metadata: members,
            retryAfter: response.retryAfter(now: now)
        )
    }

    /// Whether this is not the API's answer to what was asked: anything but a 4xx (a 5xx, a
    /// redirect nobody followed). Show a generic message and report it; a 4xx is the app's to
    /// handle by `code`.
    public var isUnexpected: Bool {
        !(400..<500).contains(status)
    }

    public var errorDescription: String? { message }
}

/// Everything a generated operation can throw, in one closed set.
///
///     do { try await api.pet.createPet(body: cat) }
///     catch let MoldaError.api(error) where error.code == "pet.sold" { … }
///     catch let error where error.isUnexpected { report(error) }
public enum MoldaError: Error, Sendable, LocalizedError {
    /// The server answered outside the operation's success statuses.
    case api(ApiError)
    /// No answer: offline, timed out, TLS, DNS. The transport's error is kept.
    case network(any Error)
    /// An answer that is not what the document says it is.
    case decoding(any Error)
    /// The request broke its schema's rules before it was sent (`validateRequests`).
    case validation([ValidationIssue])
    /// The task was cancelled; nothing to show.
    case cancelled

    /// Whether this is worth reporting rather than handling: a non-4xx answer, no answer, or an
    /// answer that does not decode. A 4xx, a validation and a cancellation are expected.
    public var isUnexpected: Bool {
        switch self {
        case .api(let error): error.isUnexpected
        case .network, .decoding: true
        case .validation, .cancelled: false
        }
    }

    /// The API error, when the server answered with one.
    public var apiError: ApiError? {
        if case .api(let error) = self { return error }
        return nil
    }

    public var errorDescription: String? {
        switch self {
        case .api(let error): error.message
        case .network(let error): error.localizedDescription
        case .decoding(let error): "The response could not be read: \(error)"
        case .validation(let issues): ValidationError(issues: issues).description
        case .cancelled: "Cancelled"
        }
    }

    /// `error` as a `MoldaError`: itself, a cancellation, a validation, else a network failure.
    public init(_ error: any Error) {
        switch error {
        case let error as MoldaError: self = error
        case is CancellationError: self = .cancelled
        case let error as URLError where error.code == .cancelled: self = .cancelled
        case let error as ValidationError: self = .validation(error.issues)
        case let error as ApiError: self = .api(error)
        case let error as DecodingError: self = .decoding(error)
        default: self = .network(error)
        }
    }
}
