import Foundation
@testable import MoldaRuntime

/// A transport that answers from a closure and remembers every request it saw.
struct StubTransport: HTTPTransport {
    let recorder = RequestRecorder()
    let handler: @Sendable (HTTPRequest) async throws -> HTTPResponse

    init(_ handler: @escaping @Sendable (HTTPRequest) async throws -> HTTPResponse) {
        self.handler = handler
    }

    func send(_ request: HTTPRequest) async throws -> HTTPResponse {
        await recorder.record(request)
        return try await handler(request)
    }
}

actor RequestRecorder {
    private(set) var requests: [HTTPRequest] = []

    func record(_ request: HTTPRequest) {
        requests.append(request)
    }

    var count: Int { requests.count }
}

/// Counts calls from concurrent code.
actor Counter {
    private(set) var value = 0

    @discardableResult
    func increment() -> Int {
        value += 1
        return value
    }
}

/// Holds every caller until `size` of them arrived, then lets them all through.
actor Barrier {
    private let size: Int
    private var arrived = 0
    private var waiting: [CheckedContinuation<Void, Never>] = []

    init(size: Int) {
        self.size = size
    }

    func arrive() async {
        arrived += 1
        if arrived >= size {
            waiting.forEach { $0.resume() }
            waiting.removeAll()
            return
        }
        await withCheckedContinuation { waiting.append($0) }
    }
}

/// Records the waits a `RetryMiddleware` asks for instead of sleeping.
actor SleepRecorder {
    private(set) var waits: [Duration] = []

    func record(_ duration: Duration) {
        waits.append(duration)
    }
}

func json(_ text: String) -> Data {
    Data(text.utf8)
}

func response(_ status: Int, _ body: String = "", headers: HTTPHeaders = [:]) -> HTTPResponse {
    HTTPResponse(status: status, headers: headers, body: Data(body.utf8))
}

func text(_ data: Data?) -> String {
    data.map { String(decoding: $0, as: UTF8.self) } ?? ""
}

func encodedJSON(_ value: some Encodable) throws -> String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    return String(decoding: try encoder.encode(value), as: UTF8.self)
}

let baseURL = URL(string: "https://api.example.com/base")!
