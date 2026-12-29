import Foundation
import Network
import Testing
@testable import MoldaRuntime

/// A one-shot HTTP/1.1 server on 127.0.0.1: reads a whole request (headers and `Content-Length`
/// bytes), answers `answer` bytes, and keeps how many body bytes it read.
private final class LocalServer: @unchecked Sendable {
    private let listener: NWListener
    private let answer: Data
    private let sendsLength: Bool
    private let lock = NSLock()
    private var received = 0

    /// `sendsLength: false` answers without `Content-Length`: the body runs until the connection closes.
    init(answer: Data, sendsLength: Bool = true) throws {
        self.answer = answer
        self.sendsLength = sendsLength
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = NWEndpoint.hostPort(host: "127.0.0.1", port: .any)
        listener = try NWListener(using: parameters)
    }

    var receivedBodyBytes: Int { lock.withLock { received } }

    /// Starts listening and hands back the port.
    func start() async throws -> UInt16 {
        listener.newConnectionHandler = { [self] connection in
            connection.start(queue: .global())
            read(connection, buffer: Data())
        }
        return try await withCheckedThrowingContinuation { continuation in
            listener.stateUpdateHandler = { [listener] state in
                switch state {
                case .ready: continuation.resume(returning: listener.port!.rawValue)
                case .failed(let error): continuation.resume(throwing: error)
                default: break
                }
            }
            listener.start(queue: .global())
        }
    }

    func stop() {
        listener.cancel()
    }

    private func read(_ connection: NWConnection, buffer: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 64 * 1024) { [self] data, _, isComplete, error in
            var buffer = buffer
            if let data { buffer.append(data) }
            if let end = buffer.range(of: Data("\r\n\r\n".utf8)) {
                let head = String(decoding: buffer[..<end.lowerBound], as: UTF8.self).lowercased()
                let length = head.split(separator: "\r\n")
                    .first { $0.hasPrefix("content-length:") }
                    .flatMap { Int($0.dropFirst("content-length:".count).trimmingCharacters(in: .whitespaces)) } ?? 0
                let body = buffer.count - end.upperBound
                if body >= length {
                    lock.withLock { received = body }
                    respond(connection)
                    return
                }
            }
            if isComplete || error != nil {
                connection.cancel()
                return
            }
            read(connection, buffer: buffer)
        }
    }

    private func respond(_ connection: NWConnection) {
        let length = sendsLength ? "Content-Length: \(answer.count)\r\n" : ""
        var response = Data("HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\n\(length)Connection: close\r\n\r\n".utf8)
        response.append(answer)
        connection.send(content: response, completion: .contentProcessed { _ in connection.cancel() })
    }
}

/// Every progress report, in order.
private final class Reports: @unchecked Sendable {
    private let lock = NSLock()
    private var reports: [TransferProgress] = []

    func record(_ progress: TransferProgress) {
        lock.withLock { reports.append(progress) }
    }

    var all: [TransferProgress] { lock.withLock { reports } }
}

@Suite("Transfer progress", .serialized)
struct TransferProgressTests {
    @Test func urlSessionReportsTheBodyGoingUpAndTheAnswerComingDown() async throws {
        let upload = Data(repeating: 7, count: 512 * 1024)
        let download = Data((0..<(200 * 1024)).map { UInt8($0 % 251) })
        let server = try LocalServer(answer: download)
        let port = try await server.start()
        defer { server.stop() }
        let reports = Reports()

        let request = HTTPRequest(
            method: .post,
            path: "/files",
            headers: ["content-type": "application/octet-stream"],
            body: upload,
            baseURL: URL(string: "http://127.0.0.1:\(port)")!,
            timeout: .seconds(10),
            progress: { reports.record($0) }
        )
        let answer = try await URLSessionTransport(session: URLSession(configuration: .ephemeral)).send(request)

        #expect(answer.status == 200)
        #expect(answer.body == download)
        #expect(server.receivedBodyBytes == upload.count)

        let uploads = reports.all.filter { $0.direction == .upload }
        let downloads = reports.all.filter { $0.direction == .download }
        #expect(!uploads.isEmpty)
        #expect(uploads.last?.completedBytes == Int64(upload.count))
        #expect(uploads.last?.fractionCompleted == 1)
        #expect(uploads.map(\.completedBytes) == uploads.map(\.completedBytes).sorted())
        #expect(downloads.count > 1)
        #expect(downloads.last?.completedBytes == Int64(download.count))
        #expect(downloads.allSatisfy { $0.totalBytes == Int64(download.count) })
        #expect(downloads.map(\.completedBytes) == downloads.map(\.completedBytes).sorted())
    }

    @Test func withoutAHandlerTheAnswerIsReadAsBefore() async throws {
        let server = try LocalServer(answer: Data("ok".utf8))
        let port = try await server.start()
        defer { server.stop() }

        let request = HTTPRequest(method: .get, path: "/", baseURL: URL(string: "http://127.0.0.1:\(port)")!, timeout: .seconds(10))
        let answer = try await URLSessionTransport(session: URLSession(configuration: .ephemeral)).send(request)
        #expect(answer.status == 200)
        #expect(text(answer.body) == "ok")
    }

    @Test func withoutAContentLengthTheTotalIsUnknownAndTheLastReportHasEveryByte() async throws {
        let download = Data(repeating: 3, count: 100 * 1024)
        let server = try LocalServer(answer: download, sendsLength: false)
        let port = try await server.start()
        defer { server.stop() }
        let reports = Reports()

        let request = HTTPRequest(method: .get, path: "/", baseURL: URL(string: "http://127.0.0.1:\(port)")!, timeout: .seconds(10), progress: { reports.record($0) })
        let answer = try await URLSessionTransport(session: URLSession(configuration: .ephemeral)).send(request)

        #expect(answer.body == download)
        let downloads = reports.all.filter { $0.direction == .download }
        #expect(!downloads.isEmpty)
        #expect(downloads.allSatisfy { $0.totalBytes == nil && $0.fractionCompleted == nil })
        #expect(downloads.last?.completedBytes == Int64(download.count))
    }

    @Test func theHandlerTravelsThroughTheMiddlewaresToTheTransport() async throws {
        let reports = Reports()
        let transport = ProgressReportingTransport()
        let client = HTTPClient(configuration: ClientConfiguration(
            baseURL: baseURL,
            transport: transport,
            middlewares: [RequestIdMiddleware(), LocaleMiddleware { "pt-BR" }]
        ))
        let request = HTTPRequest(method: .get, path: "/file", progress: { reports.record($0) })
        let body = try await client.send(request, expecting: Data.self, success: [200])
        #expect(body == Data([1, 2, 3]))
        #expect(reports.all == [TransferProgress(direction: .download, completedBytes: 3, totalBytes: 3)])
        #expect(TransferProgress(direction: .upload, completedBytes: 1, totalBytes: nil).fractionCompleted == nil)
        #expect(TransferProgress(direction: .upload, completedBytes: 0, totalBytes: 0).fractionCompleted == 1)
        // A compressed answer can read more than its Content-Length: the fraction stops at 1.
        #expect(TransferProgress(direction: .download, completedBytes: 150, totalBytes: 100).fractionCompleted == 1)
    }
}

/// Answers three bytes and reports them through the request's own handler.
private struct ProgressReportingTransport: HTTPTransport {
    func send(_ request: HTTPRequest) async throws -> HTTPResponse {
        request.progress?(TransferProgress(direction: .download, completedBytes: 3, totalBytes: 3))
        return HTTPResponse(status: 200, body: Data([1, 2, 3]))
    }
}
