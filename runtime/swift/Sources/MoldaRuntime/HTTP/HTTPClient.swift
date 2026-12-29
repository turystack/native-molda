import Foundation

/// What a generated operation calls: it runs the request through the middlewares and the
/// transport, then turns the answer into the operation's type or a `MoldaError`.
///
///     var request = HTTPRequest(method: .get, path: "/pets/\(HTTPRequest.escapePathParameter(id))")
///     request.appendQuery("include", include)
///     return try await client.send(request, expecting: Pet.self, success: [200])
///
/// Any 2xx is a success, and so is any status in `success` (generated code passes the documented
/// 2xx statuses, never a 3xx). Everything else
/// is `.api(ApiError)`. An empty answer (204, 205, 304 or no body) is `Void`, or `nil` for an
/// optional type; asking it for any other type is `.decoding`. `Data` as the expected type is the
/// raw body, for downloads. Each attempt (a retry is another) gets `timeout`; one that takes
/// longer fails as `.network`.
public struct HTTPClient: Sendable {
    public let configuration: ClientConfiguration

    public init(configuration: ClientConfiguration) {
        self.configuration = configuration
    }

    /// Sends `request` and decodes the answer as `Response`.
    public func send<Response: Decodable>(
        _ request: HTTPRequest,
        expecting: Response.Type,
        success: Set<Int>
    ) async throws(MoldaError) -> Response {
        let response = try await response(for: request, success: success)
        if Response.self == Data.self, let body = response.body as? Response {
            return body
        }
        guard !response.isEmpty else {
            if let empty = (Response.self as? any EmptyAnswerValue.Type)?.emptyAnswerValue as? Response {
                return empty
            }
            throw .decoding(DecodingError.dataCorrupted(.init(
                codingPath: [],
                debugDescription: "Status \(response.status) has no body; expected \(Response.self)."
            )))
        }
        do {
            return try MoldaJSON.decoder().decode(Response.self, from: response.body)
        } catch {
            throw .decoding(error)
        }
    }

    /// Sends `request` for an operation that answers nothing worth reading; any body is ignored.
    public func send(_ request: HTTPRequest, success: Set<Int>) async throws(MoldaError) {
        _ = try await response(for: request, success: success)
    }

    /// Sends `request` and hands back the successful answer as it came: status, headers, body.
    public func response(for request: HTTPRequest, success: Set<Int>) async throws(MoldaError) -> HTTPResponse {
        guard !Task.isCancelled else { throw .cancelled }
        var request = request
        if request.baseURL == nil { request.baseURL = configuration.baseURL }
        if request.timeout == nil { request.timeout = configuration.timeout }

        let response: HTTPResponse
        do {
            response = try await chain(request)
        } catch {
            throw Task.isCancelled ? .cancelled : MoldaError(error)
        }

        guard response.isSuccess || success.contains(response.status) else {
            throw .api(ApiError(response: response))
        }
        return response
    }

    /// Encodes `body` as JSON into `request`, with its `content-type`.
    public func encode<Body: Encodable>(_ body: Body, into request: inout HTTPRequest) throws(MoldaError) {
        do {
            request.body = try MoldaJSON.encoder().encode(body)
        } catch {
            throw .decoding(error)
        }
        if !request.headers.contains("content-type") {
            request.headers["content-type"] = "application/json"
        }
    }

    /// The same, first checking `body` against its rules when `validateRequests` is on: a body
    /// that breaks one fails as `.validation` and is never sent.
    public func encode<Body: Encodable & Validatable>(_ body: Body, into request: inout HTTPRequest) throws(MoldaError) {
        if configuration.validateRequests {
            let issues = Validation.issues(of: body)
            guard issues.isEmpty else { throw .validation(issues) }
        }
        do {
            request.body = try MoldaJSON.encoder().encode(body)
        } catch {
            throw .decoding(error)
        }
        if !request.headers.contains("content-type") {
            request.headers["content-type"] = "application/json"
        }
    }

    /// The middlewares around the transport, the first one outermost.
    private func chain(_ request: HTTPRequest) async throws -> HTTPResponse {
        let transport = configuration.transport
        var next: MiddlewareNext = { request in try await Self.send(request, through: transport) }
        for middleware in configuration.middlewares.reversed() {
            let following = next
            next = { request in try await middleware.intercept(request, next: following) }
        }
        return try await next(request)
    }

    /// One attempt on the transport, given `request.timeout` to answer: longer is
    /// `URLError(.timedOut)`, a network failure, whatever the transport does with the timeout.
    private static func send(_ request: HTTPRequest, through transport: any HTTPTransport) async throws -> HTTPResponse {
        guard let timeout = request.timeout else { return try await transport.send(request) }
        return try await withThrowingTaskGroup(of: HTTPResponse?.self) { group in
            group.addTask { try await transport.send(request) }
            group.addTask {
                try await Task.sleep(for: timeout)
                return nil
            }
            defer { group.cancelAll() }
            guard let first = try await group.next(), let response = first else { throw URLError(.timedOut) }
            return response
        }
    }
}

/// What an empty answer is for a type that can be nothing: `nil` for an `Optional`.
private protocol EmptyAnswerValue {
    static var emptyAnswerValue: Self { get }
}

extension Optional: EmptyAnswerValue {
    static var emptyAnswerValue: Self { nil }
}
