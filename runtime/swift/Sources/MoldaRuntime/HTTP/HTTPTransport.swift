import Foundation

/// What puts a request on the wire and brings the answer back. `URLSessionTransport` is the
/// default; a test hands the client a stub that answers from memory.
///
/// A transport answers every status, 4xx and 5xx included; it throws only when there is no
/// answer (offline, timeout, cancelled).
public protocol HTTPTransport: Sendable {
    func send(_ request: HTTPRequest) async throws -> HTTPResponse
}

/// The next step of the chain: the following middleware, or the transport after the last one.
public typealias MiddlewareNext = @Sendable (HTTPRequest) async throws -> HTTPResponse

/// A step every request goes through on its way to the transport: it can change the request,
/// answer without sending it, send it again, or change the answer.
///
/// Middlewares run in the order of `ClientConfiguration.middlewares`, the first one outermost.
/// A useful order is `RequestIdMiddleware`, `LocaleMiddleware`, `RetryMiddleware`,
/// `BearerAuthMiddleware`: a retry keeps its request id, and a refreshed token is never retried
/// twice.
///
///     struct UserAgentMiddleware: Middleware {
///         func intercept(_ request: HTTPRequest, next: MiddlewareNext) async throws -> HTTPResponse {
///             var request = request
///             request.headers["user-agent"] = "Acme/1.0"
///             return try await next(request)
///         }
///     }
public protocol Middleware: Sendable {
    func intercept(_ request: HTTPRequest, next: MiddlewareNext) async throws -> HTTPResponse
}

/// The transport over `URLSession`. Nothing is cached by the session on Molda's behalf: the
/// request's own headers say what the server may answer from a cache.
public struct URLSessionTransport: HTTPTransport {
    public let session: URLSession

    public init(session: URLSession = .shared) {
        self.session = session
    }

    public func send(_ request: HTTPRequest) async throws -> HTTPResponse {
        guard let url = request.url else { throw URLError(.badURL) }
        var urlRequest = URLRequest(url: url)
        urlRequest.httpMethod = request.method.rawValue
        urlRequest.httpBody = request.body
        for header in request.headers {
            urlRequest.addValue(header.value, forHTTPHeaderField: header.name)
        }
        if let timeout = request.timeout {
            let components = timeout.components
            urlRequest.timeoutInterval = Double(components.seconds) + Double(components.attoseconds) / 1e18
        }

        let (data, response): (Data, URLResponse)
        if let progress = request.progress {
            (data, response) = try await Self.load(urlRequest, in: session, progress: progress)
        } else {
            (data, response) = try await session.data(for: urlRequest)
        }
        guard let httpResponse = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        var headers = HTTPHeaders()
        for (name, value) in httpResponse.allHeaderFields {
            headers.add("\(value)", for: "\(name)")
        }
        return HTTPResponse(status: httpResponse.statusCode, headers: headers, body: data)
    }

    /// The answer with `progress` told of the body going up (the task delegate's
    /// `didSendBodyData`) and of the answer coming down (the task's `countOfBytesReceived`, observed
    /// from `didCreateTask`), then once more when the answer is whole: every byte read, and the
    /// `Content-Length` as the total, `nil` without one. Nothing is told after this returns or
    /// throws.
    private static func load(
        _ urlRequest: URLRequest,
        in session: URLSession,
        progress: @escaping TransferProgressHandler
    ) async throws -> (Data, URLResponse) {
        let delegate = TransferProgressDelegate(progress)
        defer { delegate.finish() }
        let (data, response) = try await session.data(for: urlRequest, delegate: delegate)
        delegate.finish()
        let total = response.expectedContentLength >= 0 ? response.expectedContentLength : nil
        progress(TransferProgress(direction: .download, completedBytes: Int64(data.count), totalBytes: total))
        return (data, response)
    }
}

/// Hands `URLSession`'s upload callbacks and the task's received byte count to a request's
/// progress handler.
private final class TransferProgressDelegate: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    private let progress: TransferProgressHandler
    private let lock = NSLock()
    private var observation: NSKeyValueObservation?
    private var isFinished = false

    init(_ progress: @escaping TransferProgressHandler) {
        self.progress = progress
    }

    func urlSession(_ session: URLSession, didCreateTask task: URLSessionTask) {
        let observation = task.observe(\.countOfBytesReceived, options: [.new]) { [weak self] task, _ in
            let received = task.countOfBytesReceived
            guard received > 0 else { return }
            let expected = task.countOfBytesExpectedToReceive
            self?.report(TransferProgress(direction: .download, completedBytes: received, totalBytes: expected > 0 ? expected : nil))
        }
        lock.withLock { self.observation = observation }
    }

    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        didSendBodyData bytesSent: Int64,
        totalBytesSent: Int64,
        totalBytesExpectedToSend: Int64
    ) {
        report(TransferProgress(
            direction: .upload,
            completedBytes: totalBytesSent,
            totalBytes: totalBytesExpectedToSend >= 0 ? totalBytesExpectedToSend : nil
        ))
    }

    /// Tells the handler, unless the transfer has ended: a callback that comes late is dropped, so
    /// the caller's last report stays the last.
    private func report(_ transfer: TransferProgress) {
        lock.lock()
        defer { lock.unlock() }
        guard !isFinished else { return }
        progress(transfer)
    }

    /// Stops observing and telling: the answer is whole, or the transfer failed.
    func finish() {
        let observation = lock.withLock { () -> NSKeyValueObservation? in
            isFinished = true
            defer { self.observation = nil }
            return self.observation
        }
        observation?.invalidate()
    }
}

/// How far a transfer has gone: the body going up, or the answer coming down.
public struct TransferProgress: Hashable, Sendable {
    public enum Direction: Hashable, Sendable {
        case upload
        case download
    }

    public var direction: Direction
    /// Bytes moved so far.
    public var completedBytes: Int64
    /// Bytes in all, when the other side said (`Content-Length`); `nil` when it did not.
    public var totalBytes: Int64?

    public init(direction: Direction, completedBytes: Int64, totalBytes: Int64?) {
        self.direction = direction
        self.completedBytes = completedBytes
        self.totalBytes = totalBytes
    }

    /// `completedBytes / totalBytes`, from 0 to 1 (never over: a compressed answer can read more
    /// bytes than its `Content-Length`); `nil` without a total.
    public var fractionCompleted: Double? {
        guard let totalBytes else { return nil }
        return totalBytes <= 0 ? 1 : min(1, Double(completedBytes) / Double(totalBytes))
    }
}

/// What a request tells of its progress. It may run on any thread: hop to the main actor to draw.
public typealias TransferProgressHandler = @Sendable (TransferProgress) -> Void

/// Everything a generated API needs to reach its server.
///
///     let api = CustomerApi(configuration: .init(baseURL: url, middlewares: [LocaleMiddleware { "pt-BR" }]))
public struct ClientConfiguration: Sendable {
    /// Where every operation's path starts: `https://api.acme.com`.
    public var baseURL: URL
    public var transport: any HTTPTransport
    /// Run in order, the first outermost.
    public var middlewares: [any Middleware]
    /// How long a request may take before it fails as `.network`; 10 seconds by default.
    public var timeout: Duration
    /// Whether a request body is checked against its schema before it is sent; a body that breaks
    /// a rule fails as `.validation` without reaching the network. Off by default (opt-in), as on
    /// Kotlin.
    public var validateRequests: Bool

    public init(
        baseURL: URL,
        transport: any HTTPTransport = URLSessionTransport(),
        middlewares: [any Middleware] = [],
        timeout: Duration = .seconds(10),
        validateRequests: Bool = false
    ) {
        self.baseURL = baseURL
        self.transport = transport
        self.middlewares = middlewares
        self.timeout = timeout
        self.validateRequests = validateRequests
    }
}
