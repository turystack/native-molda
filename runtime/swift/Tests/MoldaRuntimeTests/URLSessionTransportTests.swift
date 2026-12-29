import Foundation
import Testing
@testable import MoldaRuntime

/// Answers `URLSession` requests from memory and keeps the last one it saw.
final class StubURLProtocol: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var lastRequest: URLRequest?
    nonisolated(unsafe) static var lastBody: Data?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.lastRequest = request
        Self.lastBody = request.httpBody ?? request.httpBodyStream.map(Self.read)
        let response = HTTPURLResponse(
            url: request.url!, statusCode: 418, httpVersion: "HTTP/1.1",
            headerFields: ["Retry-After": "3", "Content-Type": "application/json"]
        )!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(#"{"code":"pet.teapot","message":"I am a teapot"}"#.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}

    private static func read(_ stream: InputStream) -> Data {
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 1024)
        while stream.hasBytesAvailable {
            let count = stream.read(&buffer, maxLength: buffer.count)
            guard count > 0 else { break }
            data.append(buffer, count: count)
        }
        return data
    }
}

@Suite("URLSessionTransport")
struct URLSessionTransportTests {
    @Test func sendsTheRequestAsBuiltAndReturnsEveryStatus() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [StubURLProtocol.self]
        let transport = URLSessionTransport(session: URLSession(configuration: configuration))

        let request = HTTPRequest(
            method: .put,
            path: "/pets/7",
            query: [(name: "ids", value: "a"), (name: "ids", value: "b"), (name: "cursor", value: nil)],
            headers: ["x-request-id": "abc"],
            body: Data(#"{"name":"Rex"}"#.utf8),
            baseURL: baseURL,
            timeout: .milliseconds(2500)
        )
        let answer = try await transport.send(request)

        let sent = try #require(StubURLProtocol.lastRequest)
        #expect(sent.httpMethod == "PUT")
        #expect(sent.url?.absoluteString == "https://api.example.com/base/pets/7?ids=a&ids=b&cursor=null")
        #expect(sent.value(forHTTPHeaderField: "X-Request-Id") == "abc")
        #expect(sent.timeoutInterval == 2.5)
        #expect(text(StubURLProtocol.lastBody) == #"{"name":"Rex"}"#)

        #expect(answer.status == 418)
        #expect(answer.headers["retry-after"] == "3")
        #expect(ApiError(response: answer).code == "pet.teapot")
    }

    @Test func aRequestWithoutABaseURLIsABadURL() async {
        await #expect(throws: URLError(.badURL)) {
            try await URLSessionTransport().send(HTTPRequest(method: .get, path: "/"))
        }
    }
}
