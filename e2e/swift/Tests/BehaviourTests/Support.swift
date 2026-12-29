import Foundation
import MoldaRuntime
import Testing

/// A transport that answers every request with one canned response and keeps what it was sent.
final class StubTransport: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var sent: [HTTPRequest] = []
    private let status: Int
    private let body: String
    private let headers: HTTPHeaders

    init(status: Int = 200, body: String = "", headers: HTTPHeaders = ["content-type": "application/json"]) {
        self.status = status
        self.body = body
        self.headers = headers
    }

    func send(_ request: HTTPRequest) async throws -> HTTPResponse {
        lock.withLock { sent.append(request) }
        return HTTPResponse(status: status, headers: headers, body: Data(body.utf8))
    }

    /// Every request that reached the transport, in order.
    var requests: [HTTPRequest] {
        lock.withLock { sent }
    }

    /// The only request that reached the transport.
    var request: HTTPRequest? {
        let requests = requests
        return requests.count == 1 ? requests[0] : nil
    }
}

let baseURL = URL(string: "https://api.example.com")!

func configuration(_ transport: StubTransport, validateRequests: Bool = false) -> ClientConfiguration {
    ClientConfiguration(baseURL: baseURL, transport: transport, validateRequests: validateRequests)
}

func json(_ text: String) -> Data {
    Data(text.utf8)
}

func decode<Value: Decodable>(_ type: Value.Type, _ text: String) throws -> Value {
    try JSONDecoder().decode(Value.self, from: json(text))
}

/// The JSON of `value` with sorted keys, for exact comparisons.
func encodedJSON(_ value: some Encodable) throws -> String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    return String(decoding: try encoder.encode(value), as: UTF8.self)
}

func text(_ data: Data?) -> String {
    data.map { String(decoding: $0, as: UTF8.self) } ?? ""
}

/// Runs `body` and hands back the `MoldaError` it threw, or `nil` when it threw none.
func moldaError<Value>(_ body: () async throws -> Value) async -> MoldaError? {
    do {
        _ = try await body()
        return nil
    } catch let error as MoldaError {
        return error
    } catch {
        Issue.record("not a MoldaError: \(error)")
        return nil
    }
}
