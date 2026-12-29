import Foundation
import Testing
@testable import MoldaRuntime

private func run(
    _ middleware: some Middleware,
    _ request: HTTPRequest = HTTPRequest(method: .get, path: "/"),
    transport: StubTransport
) async throws -> HTTPResponse {
    try await middleware.intercept(request) { request in try await transport.send(request) }
}

@Suite("LocaleMiddleware")
struct LocaleMiddlewareTests {
    @Test func setsAcceptLanguage() async throws {
        let transport = StubTransport { _ in response(200) }
        _ = try await run(LocaleMiddleware { "pt-BR" }, transport: transport)
        #expect(await transport.recorder.requests.first?.headers["accept-language"] == "pt-BR")
    }

    @Test func neverOverridesAHeaderAlreadySet() async throws {
        let transport = StubTransport { _ in response(200) }
        _ = try await run(LocaleMiddleware { "pt-BR" }, HTTPRequest(method: .get, path: "/", headers: ["Accept-Language": "en"]), transport: transport)
        #expect(await transport.recorder.requests.first?.headers.values(for: "accept-language") == ["en"])
    }

    @Test func sendsNothingForNilOrBlank() async throws {
        let transport = StubTransport { _ in response(200) }
        _ = try await run(LocaleMiddleware { nil }, transport: transport)
        _ = try await run(LocaleMiddleware { "  " }, transport: transport)
        #expect(await transport.recorder.requests.allSatisfy { !$0.headers.contains("accept-language") })
    }

    @Test func readsTheLocaleOnEveryRequest() async throws {
        let counter = Counter()
        let transport = StubTransport { _ in response(200) }
        let middleware = LocaleMiddleware { await counter.increment() == 1 ? "pt-BR" : "en-US" }
        _ = try await run(middleware, transport: transport)
        _ = try await run(middleware, transport: transport)
        #expect(await transport.recorder.requests.map { $0.headers["accept-language"] } == ["pt-BR", "en-US"])
    }
}

@Suite("RequestIdMiddleware")
struct RequestIdMiddlewareTests {
    @Test func addsALowercaseUUID() async throws {
        let transport = StubTransport { _ in response(200) }
        _ = try await run(RequestIdMiddleware(), transport: transport)
        let id = try #require(await transport.recorder.requests.first?.headers["x-request-id"])
        #expect(UUID(uuidString: id) != nil)
        #expect(id == id.lowercased())
    }

    @Test func keepsAnIdAlreadySet() async throws {
        let transport = StubTransport { _ in response(200) }
        _ = try await run(RequestIdMiddleware(), HTTPRequest(method: .get, path: "/", headers: ["X-Request-Id": "abc"]), transport: transport)
        #expect(await transport.recorder.requests.first?.headers.values(for: "x-request-id") == ["abc"])
    }

    @Test func aRetryKeepsTheSameId() async throws {
        let counter = Counter()
        let transport = StubTransport { _ in await counter.increment() == 1 ? response(503) : response(200) }
        let configuration = ClientConfiguration(
            baseURL: baseURL, transport: transport,
            middlewares: [RequestIdMiddleware(), RetryMiddleware(sleep: { _ in })]
        )
        try await HTTPClient(configuration: configuration).send(HTTPRequest(method: .get, path: "/"), success: [200])
        let ids = await transport.recorder.requests.map { $0.headers["x-request-id"] }
        #expect(ids.count == 2)
        #expect(ids[0] != nil && ids[0] == ids[1])
    }
}

@Suite("RetryMiddleware")
struct RetryMiddlewareTests {
    private func retry(_ sleeps: SleepRecorder) -> RetryMiddleware {
        RetryMiddleware(delay: .milliseconds(300), sleep: { await sleeps.record($0) })
    }

    @Test(arguments: [500, 502, 503, 408, 429])
    func retriesAnIdempotentRequestOnceOnARetryableStatus(_ status: Int) async throws {
        let sleeps = SleepRecorder()
        let counter = Counter()
        let transport = StubTransport { _ in await counter.increment() == 1 ? response(status) : response(200) }
        let answer = try await run(retry(sleeps), transport: transport)
        #expect(answer.status == 200)
        #expect(await transport.recorder.count == 2)
        #expect(await sleeps.waits == [.milliseconds(300)])
    }

    @Test func retriesOnlyOnce() async throws {
        let transport = StubTransport { _ in response(503) }
        let answer = try await run(retry(SleepRecorder()), transport: transport)
        #expect(answer.status == 503)
        #expect(await transport.recorder.count == 2)
    }

    @Test(arguments: [400, 401, 404, 409, 422])
    func neverRetriesOtherStatuses(_ status: Int) async throws {
        let transport = StubTransport { _ in response(status) }
        _ = try await run(retry(SleepRecorder()), transport: transport)
        #expect(await transport.recorder.count == 1)
    }

    @Test(arguments: [HTTPMethod.post, .patch])
    func neverRetriesPostOrPatch(_ method: HTTPMethod) async throws {
        let transport = StubTransport { _ in response(503) }
        _ = try await run(retry(SleepRecorder()), HTTPRequest(method: method, path: "/"), transport: transport)
        #expect(await transport.recorder.count == 1)
    }

    @Test func retriesAPostThatSaysItIsIdempotent() async throws {
        let counter = Counter()
        let transport = StubTransport { _ in await counter.increment() == 1 ? response(503) : response(201) }
        let answer = try await run(retry(SleepRecorder()), HTTPRequest(method: .post, path: "/", body: Data("{}".utf8), isIdempotent: true), transport: transport)
        #expect(answer.status == 201)
        #expect(await transport.recorder.requests.map { text($0.body) } == ["{}", "{}"])
    }

    @Test func waitsRetryAfterUpToFiveSeconds() async throws {
        let sleeps = SleepRecorder()
        let counter = Counter()
        let transport = StubTransport { _ in await counter.increment() == 1 ? response(429, headers: ["Retry-After": "5"]) : response(200) }
        #expect(try await run(retry(sleeps), transport: transport).status == 200)
        #expect(await sleeps.waits == [.seconds(5)])
    }

    @Test func doesNotWaitARetryAfterLongerThanFiveSeconds() async throws {
        let sleeps = SleepRecorder()
        let transport = StubTransport { _ in response(429, headers: ["Retry-After": "6"]) }
        let answer = try await run(retry(sleeps), transport: transport)
        #expect(answer.status == 429)
        #expect(await transport.recorder.count == 1)
        #expect(await sleeps.waits.isEmpty)
    }

    @Test func retriesANetworkFailure() async throws {
        let counter = Counter()
        let transport = StubTransport { _ in
            if await counter.increment() == 1 { throw URLError(.networkConnectionLost) }
            return response(200)
        }
        #expect(try await run(retry(SleepRecorder()), transport: transport).status == 200)
        #expect(await transport.recorder.count == 2)
    }

    @Test func aSecondNetworkFailureIsThrown() async {
        let transport = StubTransport { _ in throw URLError(.timedOut) }
        await #expect(throws: URLError.self) { try await run(retry(SleepRecorder()), transport: transport) }
        #expect(await transport.recorder.count == 2)
    }

    @Test func neverRetriesACancellation() async {
        let transport = StubTransport { _ in throw CancellationError() }
        await #expect(throws: CancellationError.self) { try await run(retry(SleepRecorder()), transport: transport) }
        #expect(await transport.recorder.count == 1)
    }
}

/// A session store as an app writes one: an actor that counts its refreshes.
private actor Session: BearerTokenProvider {
    private var current: String?
    private let refreshed: String?
    private let fails: Bool
    private(set) var refreshes = 0

    init(current: String?, refreshed: String?, fails: Bool = false) {
        self.current = current
        self.refreshed = refreshed
        self.fails = fails
    }

    func token() async -> String? { current }

    func refreshToken() async throws -> String? {
        refreshes += 1
        try await Task.sleep(for: .milliseconds(20))
        if fails { throw URLError(.userAuthenticationRequired) }
        current = refreshed
        return refreshed
    }
}

/// A session the person can leave for another one.
private actor SwitchingSession: BearerTokenProvider {
    private var current: String
    private var next: String
    private(set) var refreshes = 0

    init(current: String, next: String) {
        self.current = current
        self.next = next
    }

    func signIn(current: String, next: String) {
        self.current = current
        self.next = next
    }

    func token() async -> String? { current }

    func refreshToken() async throws -> String? {
        refreshes += 1
        current = next
        return current
    }
}

@Suite("BearerAuthMiddleware")
struct BearerAuthMiddlewareTests {
    private static func acceptingOnly(_ token: String) -> StubTransport {
        StubTransport { request in request.headers["authorization"] == "Bearer \(token)" ? response(200) : response(401, #"{"code":"iam.unauthorized","message":"Unauthorized"}"#) }
    }

    @Test func sendsTheToken() async throws {
        let transport = Self.acceptingOnly("t1")
        let session = Session(current: "t1", refreshed: "t2")
        #expect(try await run(BearerAuthMiddleware(provider: session), transport: transport).status == 200)
        #expect(await session.refreshes == 0)
    }

    @Test func sendsNoHeaderWithoutAToken() async throws {
        let transport = StubTransport { _ in response(200) }
        _ = try await run(BearerAuthMiddleware(provider: Session(current: nil, refreshed: nil)), transport: transport)
        #expect(await transport.recorder.requests.first?.headers.contains("authorization") == false)
    }

    @Test func refreshesOnceOnA401AndRetries() async throws {
        let transport = Self.acceptingOnly("new")
        let session = Session(current: "old", refreshed: "new")
        #expect(try await run(BearerAuthMiddleware(provider: session), transport: transport).status == 200)
        #expect(await session.refreshes == 1)
        #expect(await transport.recorder.requests.map { $0.headers["authorization"] } == ["Bearer old", "Bearer new"])
    }

    @Test func fiveConcurrent401sMakeExactlyOneRefresh() async throws {
        let barrier = Barrier(size: 5)
        let transport = StubTransport { request in
            guard request.headers["authorization"] == "Bearer new" else {
                await barrier.arrive()  // every one of the five is out with the old token before any 401 lands
                return response(401)
            }
            return response(200)
        }
        let session = Session(current: "old", refreshed: "new")
        let middleware = BearerAuthMiddleware(provider: session)
        let statuses = try await withThrowingTaskGroup(of: Int.self) { group in
            for index in 0..<5 {
                group.addTask { try await run(middleware, HTTPRequest(method: .get, path: "/\(index)"), transport: transport).status }
            }
            return try await group.reduce(into: []) { $0.append($1) }
        }
        #expect(statuses == [200, 200, 200, 200, 200])
        #expect(await session.refreshes == 1)
        let authorizations = await transport.recorder.requests.map { $0.headers["authorization"] }
        #expect(authorizations.filter { $0 == "Bearer old" }.count == 5)
        #expect(authorizations.filter { $0 == "Bearer new" }.count == 5)
    }

    @Test func aLate401ReusesATokenAlreadyRefreshed() async throws {
        // The provider keeps handing out "old", as a request that left before the refresh did.
        let refreshes = Counter()
        let middleware = BearerAuthMiddleware(token: { "old" }, refresh: { await refreshes.increment(); return "new" })
        let transport = Self.acceptingOnly("new")
        #expect(try await run(middleware, transport: transport).status == 200)
        #expect(try await run(middleware, transport: transport).status == 200)
        #expect(await refreshes.value == 1)
        #expect(await transport.recorder.requests.map { $0.headers["authorization"] } == ["Bearer old", "Bearer new", "Bearer old", "Bearer new"])
    }

    /// A1 was refreshed to A2, the person signed out and in again as someone else (B1), and B1 expires: the
    /// request is retried with B's new token, never with the A2 the middleware still remembers.
    @Test func aNewSignInNeverRetriesWithThePreviousSessionsToken() async throws {
        let session = SwitchingSession(current: "A1", next: "A2")
        let transport = StubTransport { request in
            request.headers["authorization"].map { ["Bearer A2", "Bearer B2"].contains($0) } == true ? response(200) : response(401)
        }
        let middleware = BearerAuthMiddleware(provider: session)
        #expect(try await run(middleware, transport: transport).status == 200)

        await session.signIn(current: "B1", next: "B2")
        #expect(try await run(middleware, transport: transport).status == 200)
        #expect(await transport.recorder.requests.map { $0.headers["authorization"] } == ["Bearer A1", "Bearer A2", "Bearer B1", "Bearer B2"])
        #expect(await session.refreshes == 2)
    }

    @Test func aFailedRefreshSurfacesTheOriginal401() async throws {
        let transport = Self.acceptingOnly("new")
        let session = Session(current: "old", refreshed: nil, fails: true)
        let answer = try await run(BearerAuthMiddleware(provider: session), transport: transport)
        #expect(answer.status == 401)
        #expect(ApiError(response: answer).code == "iam.unauthorized")
        #expect(await session.refreshes == 1)
        #expect(await transport.recorder.count == 1)
    }

    @Test func aNilRefreshSurfacesTheOriginal401() async throws {
        let transport = Self.acceptingOnly("new")
        let answer = try await run(BearerAuthMiddleware(token: { "old" }, refresh: { nil }), transport: transport)
        #expect(answer.status == 401)
        #expect(await transport.recorder.count == 1)
    }

    @Test func aRetryThatIs401AgainIsReturnedWithoutLooping() async throws {
        let transport = StubTransport { _ in response(401) }
        let session = Session(current: "old", refreshed: "new")
        let answer = try await run(BearerAuthMiddleware(provider: session), transport: transport)
        #expect(answer.status == 401)
        #expect(await transport.recorder.count == 2)
        #expect(await session.refreshes == 1)
    }

    @Test func aRetryThatIs401AgainGivesBackTheOriginal401() async throws {
        let counter = Counter()
        let transport = StubTransport { _ in await counter.increment() == 1 ? response(401, "first") : response(401, "second") }
        let answer = try await run(BearerAuthMiddleware(provider: Session(current: "old", refreshed: "new")), transport: transport)
        #expect(text(answer.body) == "first")
        #expect(await transport.recorder.count == 2)
    }

    @Test func leavesAnAuthorizationAlreadySet() async throws {
        let transport = StubTransport { _ in response(401) }
        let session = Session(current: "old", refreshed: "new")
        let request = HTTPRequest(method: .get, path: "/", headers: ["Authorization": "Basic abc"])
        _ = try await run(BearerAuthMiddleware(provider: session), request, transport: transport)
        #expect(await transport.recorder.requests.map { $0.headers["authorization"] } == ["Basic abc"])
        #expect(await session.refreshes == 0)
    }

    @Test func throughTheClientA401AfterAFailedRefreshIsAnApiError() async {
        let transport = Self.acceptingOnly("new")
        let configuration = ClientConfiguration(
            baseURL: baseURL, transport: transport,
            middlewares: [BearerAuthMiddleware(provider: Session(current: "old", refreshed: nil, fails: true))]
        )
        do {
            try await HTTPClient(configuration: configuration).send(HTTPRequest(method: .get, path: "/"), success: [200])
            Issue.record("expected a 401")
        } catch {
            #expect(error.apiError?.status == 401)
            #expect(error.apiError?.code == "iam.unauthorized")
        }
    }
}
