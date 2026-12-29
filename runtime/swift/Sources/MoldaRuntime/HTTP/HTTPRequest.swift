import Foundation

/// The HTTP methods an operation can have.
public enum HTTPMethod: String, Hashable, Sendable, CaseIterable {
    case get = "GET"
    case head = "HEAD"
    case options = "OPTIONS"
    case post = "POST"
    case put = "PUT"
    case patch = "PATCH"
    case delete = "DELETE"

    /// Whether sending it twice leaves the server as sending it once (RFC 9110): every method but
    /// POST and PATCH.
    public var isIdempotent: Bool {
        switch self {
        case .post, .patch: false
        default: true
        }
    }
}

/// Header names and values, names matched without regard to case (`Accept-Language` is
/// `accept-language`), kept in the order they were added.
public struct HTTPHeaders: Hashable, Sendable, Sequence, ExpressibleByDictionaryLiteral {
    public private(set) var entries: [Entry]

    public struct Entry: Hashable, Sendable {
        public var name: String
        public var value: String

        public init(name: String, value: String) {
            self.name = name
            self.value = value
        }
    }

    public init(_ entries: [Entry] = []) {
        self.entries = entries
    }

    public init(dictionaryLiteral elements: (String, String)...) {
        self.entries = elements.map { Entry(name: $0.0, value: $0.1) }
    }

    /// The first value under `name`; setting replaces every value under it, `nil` removes them.
    public subscript(name: String) -> String? {
        get { entries.first { $0.name.caseInsensitiveCompare(name) == .orderedSame }?.value }
        set {
            entries.removeAll { $0.name.caseInsensitiveCompare(name) == .orderedSame }
            if let newValue { entries.append(Entry(name: name, value: newValue)) }
        }
    }

    /// Every value under `name`, in order.
    public func values(for name: String) -> [String] {
        entries.filter { $0.name.caseInsensitiveCompare(name) == .orderedSame }.map(\.value)
    }

    /// Whether any value is set under `name`.
    public func contains(_ name: String) -> Bool {
        self[name] != nil
    }

    /// Adds a value under `name`, keeping those already there.
    public mutating func add(_ value: String, for name: String) {
        entries.append(Entry(name: name, value: value))
    }

    public func makeIterator() -> IndexingIterator<[Entry]> {
        entries.makeIterator()
    }
}

/// One call, as the generated client builds it and the middlewares see it: the path already
/// filled, the query as the contract writes it, the body already encoded.
///
/// The query is a list, not a dictionary, so a repeated parameter keeps every value
/// (`ids=a&ids=b`). A value of `nil` is a parameter sent as JSON `null` and is written `null`; a
/// parameter that is absent is simply not in the list.
public struct HTTPRequest: Sendable {
    public var method: HTTPMethod
    /// The path with its parameters filled and escaped (`escapePathParameter`): `/api/v1/pets/42`.
    public var path: String
    /// The path as the document writes it, its parameters unfilled (`/api/v1/pets/{petId}`): what
    /// `LoggingMiddleware` shows, so a parameter's value never reaches a log. Generated calls set
    /// it whenever the path has parameters.
    public var pathTemplate: String?
    public var query: [(name: String, value: String?)]
    public var headers: HTTPHeaders
    public var body: Data?
    /// Whether this call may be sent twice. Starts as the method's answer; a POST with an
    /// idempotency key can say yes, and then `RetryMiddleware` retries it.
    public var isIdempotent: Bool
    /// Where `path` starts. `HTTPClient` sets it from its configuration when it is `nil`.
    public var baseURL: URL?
    /// How long the transport waits. `HTTPClient` sets it from its configuration when it is `nil`.
    public var timeout: Duration?
    /// Told how far the body has gone up and the answer has come down, when the transport can
    /// tell (`URLSessionTransport` does). Generated operations that send or answer a file take it
    /// as `progress:`.
    public var progress: TransferProgressHandler?

    public init(
        method: HTTPMethod,
        path: String,
        pathTemplate: String? = nil,
        query: [(name: String, value: String?)] = [],
        headers: HTTPHeaders = [:],
        body: Data? = nil,
        isIdempotent: Bool? = nil,
        baseURL: URL? = nil,
        timeout: Duration? = nil,
        progress: TransferProgressHandler? = nil
    ) {
        self.method = method
        self.path = path
        self.pathTemplate = pathTemplate
        self.query = query
        self.headers = headers
        self.body = body
        self.isIdempotent = isIdempotent ?? method.isIdempotent
        self.baseURL = baseURL
        self.timeout = timeout
        self.progress = progress
    }

    /// The query as it goes on the wire, without the `?`: `ids=a&ids=b&cursor=null`. Names and
    /// values are percent-encoded except RFC 3986's unreserved characters, so `+`, `&`, `=` and
    /// spaces always arrive as written.
    public var queryString: String {
        query.map { item in
            Self.escapeQueryComponent(item.name) + "=" + (item.value.map(Self.escapeQueryComponent) ?? "null")
        }
        .joined(separator: "&")
    }

    /// The full address: `baseURL`, then `path`, then the query. `nil` without a `baseURL` or when
    /// the result is not a URL.
    public var url: URL? {
        guard let baseURL else { return nil }
        var base = baseURL.absoluteString
        while base.hasSuffix("/") { base.removeLast() }
        let path = path.isEmpty || path.hasPrefix("/") ? path : "/" + path
        let query = queryString
        return URL(string: base + path + (query.isEmpty ? "" : "?" + query))
    }

    /// The header a write sends so the server applies it once however many times it arrives.
    public static let idempotencyKeyHeader = "Idempotency-Key"

    /// A new key for `Idempotency-Key`: a random UUID in lowercase. A generated call whose operation
    /// declares the header makes one when the caller gives none, once per call, so every retry of
    /// the call repeats it.
    public static func newIdempotencyKey() -> String {
        UUID().uuidString.lowercased()
    }

    /// A path parameter escaped for its segment: `a b/c` becomes `a%20b%2Fc`.
    public static func escapePathParameter(_ value: String) -> String {
        value.addingPercentEncoding(withAllowedCharacters: unreserved) ?? value
    }

    /// A query name or value escaped for the query.
    public static func escapeQueryComponent(_ value: String) -> String {
        value.addingPercentEncoding(withAllowedCharacters: unreserved) ?? value
    }

    /// The value of a query parameter as the contract writes it: booleans `true`/`false`, numbers
    /// as written, dates and date-times in their wire form, open enums by raw value.
    public static func queryValue(_ value: some CustomStringConvertible) -> String {
        value.description
    }

    /// A floating-point query value in plain digits: `1` for `1.0`, `2.5`.
    public static func queryValue(_ value: Double) -> String {
        DecimalParsing.string(from: value)
    }

    /// A `float` query value in plain digits, by its own shortest spelling: `0.1`, not `0.100000001`.
    public static func queryValue(_ value: Float) -> String {
        guard value.isFinite, let number = Double("\(value)") else { return "\(value)" }
        return DecimalParsing.string(from: number)
    }

    /// A date-time query value: `2024-05-17T13:00:00.000Z`.
    public static func queryValue(_ value: Date) -> String {
        DateTimeFormat.string(from: value)
    }

    /// A decimal query value: `19.99`, with a dot whatever the locale.
    public static func queryValue(_ value: Decimal) -> String {
        DecimalParsing.string(from: value)
    }

    /// An open enum query value: its raw value.
    public static func queryValue<Value: OpenEnum>(_ value: Value) -> String {
        "\(value.rawValue)"
    }

    private static let unreserved = CharacterSet(
        charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~"
    )
}

extension HTTPRequest {
    /// Adds `name` once per element of `values` (`ids=a&ids=b`); `nil` adds nothing, as an absent
    /// parameter does.
    public mutating func appendQuery(_ name: String, _ values: [String]?) {
        guard let values else { return }
        query.append(contentsOf: values.map { (name: name, value: Optional($0)) })
    }

    /// Adds `name=value`; `nil` adds nothing, as an absent parameter does.
    public mutating func appendQuery(_ name: String, _ value: String?) {
        guard let value else { return }
        query.append((name: name, value: value))
    }

    /// Adds a parameter that can be absent, `null` or a value: absent adds nothing, null adds
    /// `name=null`.
    public mutating func appendQuery(_ name: String, _ field: Field<String>) {
        switch field {
        case .absent: return
        case .null: query.append((name: name, value: nil))
        case .value(let value): query.append((name: name, value: value))
        }
    }
}

/// What came back: the status, the headers and the raw body (empty when there was none).
public struct HTTPResponse: Hashable, Sendable {
    public var status: Int
    public var headers: HTTPHeaders
    public var body: Data

    public init(status: Int, headers: HTTPHeaders = [:], body: Data = Data()) {
        self.status = status
        self.headers = headers
        self.body = body
    }

    /// Whether the status is 2xx.
    public var isSuccess: Bool { (200..<300).contains(status) }

    /// Whether the answer carries no content: 204, 205, 304 or a body with nothing in it.
    public var isEmpty: Bool {
        [204, 205, 304].contains(status) || body.isEmpty
            || body.allSatisfy { $0 == 0x20 || $0 == 0x0A || $0 == 0x0D || $0 == 0x09 }
    }

    /// The `Retry-After` header as a wait from `now`: whole seconds (`120`) or an HTTP date
    /// (`Wed, 21 Oct 2026 07:28:00 GMT`); a date in the past is zero.
    public func retryAfter(now: Date = Date()) -> Duration? {
        guard let text = headers["retry-after"]?.trimmingCharacters(in: .whitespaces), !text.isEmpty else { return nil }
        if let seconds = Int(text), seconds >= 0 {
            return .seconds(seconds)
        }
        guard let date = Self.httpDate(text) else { return nil }
        let interval = max(0, date.timeIntervalSince(now))
        return .milliseconds(Int64((interval * 1000).rounded()))
    }

    /// An HTTP date in any of the three forms RFC 9110 lets a recipient read.
    static func httpDate(_ text: String) -> Date? {
        for format in ["EEE, dd MMM yyyy HH:mm:ss zzz", "EEEE, dd-MMM-yy HH:mm:ss zzz", "EEE MMM d HH:mm:ss yyyy"] {
            let formatter = DateFormatter()
            formatter.locale = Locale(identifier: "en_US_POSIX")
            formatter.timeZone = TimeZone(identifier: "GMT")
            formatter.dateFormat = format
            if let date = formatter.date(from: text) { return date }
        }
        return nil
    }
}
