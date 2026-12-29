import Foundation
import Testing
@testable import MoldaRuntime

private struct Profile: Codable, Equatable {
    var name: String
}

private struct NewCat: Codable, Validatable {
    var name: String
    func validate(into context: inout ValidationContext) {
        context.string(name, at: "name", minLength: 1)
    }
}

private func client(_ transport: StubTransport, middlewares: [any Middleware] = [], validateRequests: Bool = true) -> HTTPClient {
    HTTPClient(configuration: ClientConfiguration(
        baseURL: baseURL, transport: transport, middlewares: middlewares, validateRequests: validateRequests
    ))
}

/// Runs `body` and hands back the `MoldaError` it threw.
private func moldaError(_ body: () async throws -> Void) async -> MoldaError? {
    do {
        try await body()
        return nil
    } catch let error as MoldaError {
        return error
    } catch {
        Issue.record("not a MoldaError: \(error)")
        return nil
    }
}

@Suite("Query string")
struct QueryStringTests {
    @Test func repeatsKeysWritesNullAndKeepsOrder() {
        var request = HTTPRequest(method: .get, path: "/pets")
        request.appendQuery("ids", ["a", "b"])
        request.appendQuery("cursor", Field<String>.null)
        request.appendQuery("limit", "20")
        request.appendQuery("absent", String?.none)
        request.appendQuery("absentList", [String]?.none)
        request.appendQuery("absentField", Field<String>.absent)
        request.appendQuery("literal", "null")
        #expect(request.queryString == "ids=a&ids=b&cursor=null&limit=20&literal=null")
    }

    @Test func escapesEverythingButUnreserved() {
        let request = HTTPRequest(method: .get, path: "/search", query: [(name: "q", value: "a b&c=d+e/é"), (name: "x y", value: "~._-")])
        #expect(request.queryString == "q=a%20b%26c%3Dd%2Be%2F%C3%A9&x%20y=~._-")
    }

    @Test func buildsTheURLFromBaseAndPath() {
        var request = HTTPRequest(method: .get, path: "/pets/\(HTTPRequest.escapePathParameter("a b/c"))", query: [(name: "n", value: "1")])
        #expect(request.url == nil)
        request.baseURL = URL(string: "https://api.example.com/base/")!
        #expect(request.url?.absoluteString == "https://api.example.com/base/pets/a%20b%2Fc?n=1")
        request.query = []
        request.path = "pets"
        #expect(request.url?.absoluteString == "https://api.example.com/base/pets")
    }

    @Test func queryValuesUseTheWireForms() {
        #expect(HTTPRequest.queryValue(true) == "true")
        #expect(HTTPRequest.queryValue(42) == "42")
        #expect(HTTPRequest.queryValue(Date(timeIntervalSince1970: 0)) == "1970-01-01T00:00:00.000Z")
        #expect(HTTPRequest.queryValue(Decimal(string: "19.99")!) == "19.99")
        #expect(HTTPRequest.queryValue(CalendarDate(year: 2024, month: 1, day: 2)!) == "2024-01-02")
        #expect(HTTPRequest.queryValue(PetStatus.unknown("lost")) == "lost")
        #expect(HTTPRequest.queryValue(Priority.high) == "2")
    }

    @Test func idempotencyFollowsTheMethodUnlessSaid() {
        #expect(HTTPRequest(method: .get, path: "/").isIdempotent)
        #expect(HTTPRequest(method: .put, path: "/").isIdempotent)
        #expect(HTTPRequest(method: .delete, path: "/").isIdempotent)
        #expect(!HTTPRequest(method: .post, path: "/").isIdempotent)
        #expect(!HTTPRequest(method: .patch, path: "/").isIdempotent)
        #expect(HTTPRequest(method: .post, path: "/", isIdempotent: true).isIdempotent)
    }

    @Test func headersIgnoreCase() {
        var headers: HTTPHeaders = ["Accept-Language": "pt-BR"]
        #expect(headers["accept-language"] == "pt-BR")
        headers["ACCEPT-LANGUAGE"] = "en"
        #expect(headers.values(for: "accept-language") == ["en"])
        headers.add("a=1", for: "Set-Cookie")
        headers.add("b=2", for: "set-cookie")
        #expect(headers.values(for: "SET-COOKIE") == ["a=1", "b=2"])
        headers["set-cookie"] = nil
        #expect(!headers.contains("set-cookie"))
    }
}

@Suite("HTTPClient")
struct HTTPClientTests {
    @Test func decodesASuccessAndFillsBaseURLAndTimeout() async throws {
        let transport = StubTransport { _ in response(200, #"{"name":"Ana","ignored":1}"#) }
        let profile = try await client(transport).send(HTTPRequest(method: .get, path: "/me"), expecting: Profile.self, success: [200])
        #expect(profile == Profile(name: "Ana"))
        let sent = try #require(await transport.recorder.requests.first)
        #expect(sent.url?.absoluteString == "https://api.example.com/base/me")
        #expect(sent.timeout == .seconds(10))
    }

    @Test func anyTwoHundredIsASuccessAndSuccessAddsOthers() async throws {
        let created = StubTransport { _ in response(201, #"{"name":"Ana"}"#) }
        #expect(try await client(created).send(HTTPRequest(method: .post, path: "/"), expecting: Profile.self, success: [200]) == Profile(name: "Ana"))
        let notModified = StubTransport { _ in response(304) }
        try await client(notModified).send(HTTPRequest(method: .get, path: "/"), success: [200, 304])
        let error = await moldaError { try await client(notModified).send(HTTPRequest(method: .get, path: "/"), success: [200]) }
        #expect(error?.apiError?.status == 304)
    }

    @Test(arguments: [(204, ""), (205, ""), (200, ""), (200, " \n"), (202, #"{"queued":true}"#)])
    func emptyOrIgnoredBodiesAreVoid(_ status: Int, _ body: String) async throws {
        let transport = StubTransport { _ in response(status, body) }
        try await client(transport).send(HTTPRequest(method: .delete, path: "/pets/1"), success: [status])
    }

    @Test func anEmptyBodyForATypeIsADecodingError() async {
        let transport = StubTransport { _ in response(204) }
        let error = await moldaError { _ = try await client(transport).send(HTTPRequest(method: .get, path: "/"), expecting: Profile.self, success: [200]) }
        guard case .decoding = error else { Issue.record("expected .decoding, got \(String(describing: error))"); return }
        #expect(error?.isUnexpected == true)
    }

    @Test func anEmptyBodyForAnOptionalTypeIsNil() async throws {
        let transport = StubTransport { _ in response(204) }
        let profile = try await client(transport).send(HTTPRequest(method: .get, path: "/"), expecting: Profile?.self, success: [200])
        #expect(profile == nil)
    }

    @Test func anAttemptLongerThanTheTimeoutIsANetworkFailure() async {
        let transport = StubTransport { _ in
            try await Task.sleep(for: .seconds(30))
            return response(200)
        }
        let configuration = ClientConfiguration(baseURL: baseURL, transport: transport, timeout: .milliseconds(50))
        let error = await moldaError { try await HTTPClient(configuration: configuration).send(HTTPRequest(method: .get, path: "/"), success: [200]) }
        guard case .network(let underlying) = error else { Issue.record("expected .network, got \(String(describing: error))"); return }
        #expect((underlying as? URLError)?.code == .timedOut)
    }

    @Test func aCallsOwnTimeoutReplacesTheConfigurationsForEachAttempt() async throws {
        // Scaled down from 10 s and 30 s: the configuration allows 100 ms, the call 2 s, an attempt takes 300 ms.
        let transport = StubTransport { _ in
            try await Task.sleep(for: .milliseconds(300))
            return response(200)
        }
        let configuration = ClientConfiguration(baseURL: baseURL, transport: transport, timeout: .milliseconds(100))
        let client = HTTPClient(configuration: configuration)

        try await client.send(HTTPRequest(method: .get, path: "/", timeout: .seconds(2)), success: [200])
        let error = await moldaError { try await client.send(HTTPRequest(method: .get, path: "/"), success: [200]) }
        guard case .network(let underlying) = error else { Issue.record("expected .network, got \(String(describing: error))"); return }
        #expect((underlying as? URLError)?.code == .timedOut)
        #expect(await transport.recorder.requests.map(\.timeout) == [.seconds(2), .milliseconds(100)])
    }

    @Test func aCallsOwnTimeoutCanBeShorterThanTheConfigurations() async {
        let transport = StubTransport { _ in
            try await Task.sleep(for: .seconds(5))
            return response(200)
        }
        let error = await moldaError {
            try await client(transport).send(HTTPRequest(method: .get, path: "/", timeout: .milliseconds(50)), success: [200])
        }
        guard case .network(let underlying) = error else { Issue.record("expected .network, got \(String(describing: error))"); return }
        #expect((underlying as? URLError)?.code == .timedOut)
    }

    @Test func aBodyOfTheWrongShapeIsADecodingError() async {
        let transport = StubTransport { _ in response(200, #"{"title":"x"}"#) }
        let error = await moldaError { _ = try await client(transport).send(HTTPRequest(method: .get, path: "/"), expecting: Profile.self, success: [200]) }
        guard case .decoding(let underlying) = error else { Issue.record("expected .decoding"); return }
        #expect(underlying is DecodingError)
    }

    @Test func aJSONBodyNeverEscapesASlash() throws {
        var request = HTTPRequest(method: .post, path: "/profiles")
        try client(StubTransport { _ in HTTPResponse(status: 204) }).encode(Profile(name: "https://tury.dev/a"), into: &request)
        #expect(String(decoding: request.body ?? Data(), as: UTF8.self) == #"{"name":"https://tury.dev/a"}"#)
        #expect(String(decoding: try MoldaJSON.encoder().encode(["a/b"]), as: UTF8.self) == #"["a/b"]"#)
    }

    @Test func dataIsTheRawBody() async throws {
        let transport = StubTransport { _ in response(200, "%PDF-1.7") }
        let data = try await client(transport).send(HTTPRequest(method: .get, path: "/invoice.pdf"), expecting: Data.self, success: [200])
        #expect(text(data) == "%PDF-1.7")
    }

    @Test func mapsTheTurystackErrorBody() async {
        let body = #"""
        {"status_code":422,"code":"pet.name_taken","message":"Name already taken",
         "errors":[{"path":"owner.email","code":"invalid_format","message":"Invalid email"},{"path":["tags",0],"code":"too_small","message":"Too short"}],
         "resource_id":"pet_1","limits":{"max":3}}
        """#
        let transport = StubTransport { _ in response(422, body) }
        let error = await moldaError { try await client(transport).send(HTTPRequest(method: .post, path: "/pets"), success: [201]) }
        guard case .api(let apiError) = error else { Issue.record("expected .api"); return }
        #expect(apiError.status == 422)
        #expect(apiError.code == "pet.name_taken")
        #expect(apiError.message == "Name already taken")
        #expect(apiError.fieldErrors == [
            FieldError(path: "owner.email", code: "invalid_format", message: "Invalid email"),
            FieldError(path: "tags.0", code: "too_small", message: "Too short"),
        ])
        #expect(apiError.fieldErrors[0].pathComponents == ["owner", "email"])
        #expect(apiError.metadata == ["resource_id": "pet_1", "limits": ["max": 3]])
        #expect(apiError.retryAfter == nil)
        #expect(!apiError.isUnexpected)
        #expect(error?.isUnexpected == false)
    }

    @Test func aForeignBodyStillMakesAnApiError() async {
        let transport = StubTransport { _ in response(502, "<html>Bad gateway</html>") }
        let error = await moldaError { try await client(transport).send(HTTPRequest(method: .get, path: "/"), success: [200]) }
        guard case .api(let apiError) = error else { Issue.record("expected .api"); return }
        #expect(apiError.status == 502)
        #expect(apiError.code == nil)
        #expect(apiError.message == "HTTP 502")
        #expect(apiError.fieldErrors.isEmpty && apiError.metadata.isEmpty)
        #expect(apiError.isUnexpected)
    }

    @Test func readsRetryAfterInSecondsAndAsAnHTTPDate() {
        let now = Date(timeIntervalSince1970: 1_445_412_480)  // Wed, 21 Oct 2015 07:28:00 GMT
        let seconds = ApiError(response: response(429, #"{"code":"http.rate_limited","message":"Slow down"}"#, headers: ["Retry-After": "120"]), now: now)
        #expect(seconds.retryAfter == .seconds(120))
        #expect(seconds.code == "http.rate_limited")
        let date = ApiError(response: response(503, headers: ["retry-after": "Wed, 21 Oct 2015 07:28:30 GMT"]), now: now)
        #expect(date.retryAfter == .seconds(30))
        let past = ApiError(response: response(503, headers: ["retry-after": "Wed, 21 Oct 2015 07:00:00 GMT"]), now: now)
        #expect(past.retryAfter == .zero)
        let garbage = ApiError(response: response(503, headers: ["retry-after": "soon"]), now: now)
        #expect(garbage.retryAfter == nil)
    }

    @Test func isUnexpectedIsNotAFourHundred() {
        #expect(!ApiError(status: 400, message: "").isUnexpected)
        #expect(!ApiError(status: 499, message: "").isUnexpected)
        #expect(ApiError(status: 500, message: "").isUnexpected)
        #expect(ApiError(status: 302, message: "").isUnexpected)
        #expect(MoldaError.network(URLError(.notConnectedToInternet)).isUnexpected)
        #expect(!MoldaError.validation([]).isUnexpected)
        #expect(!MoldaError.cancelled.isUnexpected)
    }

    @Test func aNetworkFailureIsNetwork() async {
        let transport = StubTransport { _ in throw URLError(.notConnectedToInternet) }
        let error = await moldaError { try await client(transport).send(HTTPRequest(method: .get, path: "/"), success: [200]) }
        guard case .network(let underlying) = error else { Issue.record("expected .network"); return }
        #expect((underlying as? URLError)?.code == .notConnectedToInternet)
    }

    @Test(arguments: [0, 1])
    func cancellationIsCancelled(_ kind: Int) async {
        let transport = StubTransport { _ in
            if kind == 0 { throw CancellationError() }
            throw URLError(.cancelled)
        }
        let error = await moldaError { try await client(transport).send(HTTPRequest(method: .get, path: "/"), success: [200]) }
        guard case .cancelled = error else { Issue.record("expected .cancelled, got \(String(describing: error))"); return }
    }

    @Test func cancellingTheTaskIsCancelled() async {
        let transport = StubTransport { _ in
            try await Task.sleep(for: .seconds(30))
            return response(200)
        }
        let task = Task { await moldaError { try await client(transport).send(HTTPRequest(method: .get, path: "/"), success: [200]) } }
        try? await Task.sleep(for: .milliseconds(50))
        task.cancel()
        let error = await task.value
        guard case .cancelled = error else { Issue.record("expected .cancelled, got \(String(describing: error))"); return }
    }

    @Test func middlewaresRunFirstOutermost() async throws {
        struct Tag: Middleware {
            let name: String
            func intercept(_ request: HTTPRequest, next: MiddlewareNext) async throws -> HTTPResponse {
                var request = request
                request.headers.add(name, for: "x-order")
                var response = try await next(request)
                response.headers.add(name, for: "x-back")
                return response
            }
        }
        let transport = StubTransport { request in
            HTTPResponse(status: 200, headers: ["x-seen": request.headers.values(for: "x-order").joined(separator: ",")])
        }
        let answer = try await client(transport, middlewares: [Tag(name: "a"), Tag(name: "b")])
            .response(for: HTTPRequest(method: .get, path: "/"), success: [200])
        #expect(answer.headers["x-seen"] == "a,b")
        #expect(answer.headers.values(for: "x-back") == ["b", "a"])
    }

    @Test func requestsAreNotValidatedUnlessTheAppAsks() throws {
        let configuration = ClientConfiguration(baseURL: baseURL)
        #expect(configuration.validateRequests == false, "validateRequests is opt-in, as on Kotlin")

        var request = HTTPRequest(method: .post, path: "/cats")
        try HTTPClient(configuration: ClientConfiguration(baseURL: baseURL, transport: StubTransport { _ in response(201) }))
            .encode(NewCat(name: ""), into: &request)
        #expect(text(request.body) == #"{"name":""}"#)
    }

    @Test func encodeValidatesBeforeSending() throws {
        let transport = StubTransport { _ in response(201) }
        var request = HTTPRequest(method: .post, path: "/cats")
        #expect(throws: MoldaError.self) {
            try client(transport).encode(NewCat(name: ""), into: &request)
        }
        do {
            try client(transport).encode(NewCat(name: ""), into: &request)
        } catch {
            guard case .validation(let issues) = error else { Issue.record("expected .validation"); return }
            #expect(issues.map(\.code) == ["too_small"])
        }
        #expect(request.body == nil)

        try client(transport, validateRequests: false).encode(NewCat(name: ""), into: &request)
        #expect(text(request.body) == #"{"name":""}"#)
        #expect(request.headers["content-type"] == "application/json")

        var plain = HTTPRequest(method: .post, path: "/profiles", headers: ["Content-Type": "application/merge-patch+json"])
        try client(transport).encode(Profile(name: "Ana"), into: &plain)
        #expect(plain.headers["content-type"] == "application/merge-patch+json")
    }
}
