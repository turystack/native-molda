import Foundation
import Testing
@testable import MoldaRuntime

// `molda/conformance/logging.json`, which the Kotlin runtime reads too (ConformanceTest.kt).

private let loggingFile: LoggingFile = {
    let url = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent()
        .deletingLastPathComponent()
        .deletingLastPathComponent()
        .appendingPathComponent("../../conformance/logging.json")
        .standardizedFileURL
    do {
        return try JSONDecoder().decode(LoggingFile.self, from: Data(contentsOf: url))
    } catch {
        fatalError("Cannot read \(url.path): \(error)")
    }
}()

struct LoggingFile: Decodable, Sendable {
    struct KeyCase: Decodable, Sendable, CustomTestStringConvertible {
        var key: String
        var extra: [String]?
        var request: Bool
        var response: Bool
        var testDescription: String { key }
    }

    struct TextCase: Decodable, Sendable, CustomTestStringConvertible {
        var text: String
        var redacted: String
        var testDescription: String { text }
    }

    var keys: [KeyCase]
    var texts: [TextCase]
    var cases: [LoggingCase]
}

struct LoggingCase: Decodable, Sendable, CustomTestStringConvertible {
    struct Options: Decodable, Sendable {
        var includeHeaders: Bool?
        var includeBodies: Bool?
        var redactedKeys: [String]?
    }

    struct Request: Decodable, Sendable {
        struct QueryItem: Decodable, Sendable {
            var name: String
            var value: String
        }

        var method: String
        var path: String
        var pathTemplate: String?
        var query: [QueryItem]?
        var headers: [String: String]?
        var body: JSONValue?
        var bodyText: String?
        var bodyContentType: String?
    }

    struct Answer: Decodable, Sendable {
        var status: Int
        var headers: [String: String]?
        var body: JSONValue?
        var bodyText: String?
    }

    struct Record: Decodable, Sendable {
        var method: String
        var path: String
        var status: Int?
        var outcome: String
        var durationMilliseconds: Int
        var requestId: String?
        var requestHeaders: [String: String]
        var responseHeaders: [String: String]
        var requestBodyJson: JSONValue?
        var responseBodyJson: JSONValue?
        var requestBodyText: String?
        var responseBodyText: String?
        var line: String
    }

    var name: String
    var options: Options
    var request: Request
    var answer: Answer?
    var failure: String?
    var durationMilliseconds: Int
    var record: Record

    var testDescription: String { name }
}

/// A monotonic clock moved by hand.
private final class ManualInstant: @unchecked Sendable {
    private let lock = NSLock()
    private let origin = ContinuousClock.now
    private var offset: Duration = .zero

    var now: ContinuousClock.Instant { lock.withLock { origin + offset } }

    func advance(by duration: Duration) { lock.withLock { offset += duration } }
}

/// A JSON value as bytes, written as the client writes a body.
private func bytes(of value: JSONValue) -> Data {
    (try? MoldaJSON.encoder().encode(value)) ?? Data()
}

/// A logged body read back as JSON, to compare it whatever the key order.
private func json(_ text: String?) -> JSONValue? {
    text.flatMap { try? MoldaJSON.decoder().decode(JSONValue.self, from: Data($0.utf8)) }
}

@Suite("Logging conformance")
struct LoggingConformanceTests {
    @Test(arguments: loggingFile.keys)
    func sensitiveKey(_ testCase: LoggingFile.KeyCase) {
        let extra = Set(testCase.extra ?? [])
        #expect(LogRedaction.isSensitive(key: testCase.key, in: .request, extra: extra) == testCase.request)
        #expect(LogRedaction.isSensitive(key: testCase.key, in: .response, extra: extra) == testCase.response)
    }

    @Test(arguments: loggingFile.texts)
    func redactedText(_ testCase: LoggingFile.TextCase) {
        #expect(LogRedaction.redact(text: testCase.text) == testCase.redacted)
    }

    @Test(arguments: loggingFile.cases)
    func record(_ testCase: LoggingCase) async {
        let clock = ManualInstant()
        let records = LogRecorder()
        let middleware = LoggingMiddleware(
            includeHeaders: testCase.options.includeHeaders ?? false,
            includeBodies: testCase.options.includeBodies ?? false,
            redactedKeys: Set(testCase.options.redactedKeys ?? []),
            now: { clock.now },
            log: { record in records.append(record) }
        )
        var request = HTTPRequest(
            method: HTTPMethod(rawValue: testCase.request.method)!,
            path: testCase.request.path,
            pathTemplate: testCase.request.pathTemplate,
            query: (testCase.request.query ?? []).map { (name: $0.name, value: Optional($0.value)) }
        )
        for (name, value) in testCase.request.headers ?? [:] { request.headers[name] = value }
        if let body = testCase.request.body {
            request.body = bytes(of: body)
            request.headers["content-type"] = "application/json"
        } else if let text = testCase.request.bodyText {
            request.body = Data(text.utf8)
            request.headers["content-type"] = testCase.request.bodyContentType
        }
        let answer = testCase.answer
        let failure = testCase.failure
        let duration = Duration.milliseconds(testCase.durationMilliseconds)
        do {
            _ = try await middleware.intercept(request) { _ in
                clock.advance(by: duration)
                switch failure {
                case "network": throw URLError(.notConnectedToInternet)
                case "cancelled": throw CancellationError()
                default: break
                }
                var headers = HTTPHeaders()
                for (name, value) in answer?.headers ?? [:] { headers[name] = value }
                let body = answer?.body.map(bytes) ?? answer?.bodyText.map { Data($0.utf8) } ?? Data()
                return HTTPResponse(status: answer?.status ?? 200, headers: headers, body: body)
            }
            #expect(failure == nil, "the failure passes on")
        } catch {
            #expect(failure != nil, "only a scripted failure throws: \(error)")
        }

        let logged = records.all
        #expect(logged.count == 1)
        guard let record = logged.first else { return }
        let expected = testCase.record
        #expect(record.method == expected.method)
        #expect(record.path == expected.path)
        #expect(record.status == expected.status)
        #expect(record.outcome.rawValue == expected.outcome)
        #expect(record.duration == .milliseconds(expected.durationMilliseconds))
        #expect(record.requestId == expected.requestId)
        #expect(record.requestHeaders == expected.requestHeaders)
        #expect(record.responseHeaders == expected.responseHeaders)
        if let body = expected.requestBodyJson {
            #expect(json(record.requestBody) == body)
        } else {
            #expect(record.requestBody == expected.requestBodyText)
        }
        if let body = expected.responseBodyJson {
            #expect(json(record.responseBody) == body)
        } else {
            #expect(record.responseBody == expected.responseBodyText)
        }
        #expect(record.line == expected.line)
    }

    @Test
    func passesTheAnswerOnUnchanged() async throws {
        let middleware = LoggingMiddleware(includeBodies: true) { _ in }
        let answer = HTTPResponse(status: 201, headers: ["content-type": "application/json"], body: Data(#"{"password":"kept"}"#.utf8))
        let response = try await middleware.intercept(HTTPRequest(method: .post, path: "/x")) { _ in answer }
        #expect(response == answer)
    }
}

/// Collects records from any thread.
private final class LogRecorder: @unchecked Sendable {
    private let lock = NSLock()
    private var records: [HTTPLogRecord] = []

    func append(_ record: HTTPLogRecord) { lock.withLock { records.append(record) } }

    var all: [HTTPLogRecord] { lock.withLock { records } }
}
