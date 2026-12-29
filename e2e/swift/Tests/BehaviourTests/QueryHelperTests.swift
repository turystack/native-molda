import Foundation
import MoldaQuery
import MoldaRuntime
import Testing
import TurystackConsole

/// The generated server-state helpers (`pluginSwift`'s `query`) on turystack-console.json, against
/// a scripted transport and a clock the test moves: what a screen gets from one line.
@Suite("Generated query helpers", .serialized)
@MainActor
struct QueryHelperTests {
    @Test func aGeneratedQueryDedupsAndCaches() async throws {
        let clock = HelperClock()
        let transport = ScriptedTransport(held: true) { _ in .json(200, rolePage(names: ["Support"], nextCursor: nil)) }
        let api = AcmeConsoleApi(configuration: helperConfiguration(transport))
        let client = QueryClient.onClock(clock)

        let request = api.role.getConsoleRolesQuery(limit: .variant1(10), nextCursor: "c1")
        #expect(request.key.description == "role/getConsoleRoles?limit=10&next_cursor=c1")
        #expect(request.key == QueryKey(["role", "getConsoleRoles"], ["limit": "10", "next_cursor": "c1"]))

        let screens = (0..<5).map { _ in client.query(api.role.getConsoleRolesQuery(limit: .variant1(10), nextCursor: "c1")) }
        let observing = screens.map { screen in Task { await screen.observe() } }
        try await waitUntil { transport.requests.count == 1 && screens.allSatisfy { $0.state.isFetching } }
        transport.release()
        try await waitUntil { screens.allSatisfy { $0.state.data?.data.map(\.name) == ["Support"] } }
        #expect(transport.requests.count == 1, "five screens observing one key are one request")
        #expect(transport.requests.first?.queryString == "limit=10&next_cursor=c1")

        // Fresh for the client's 30 s: a sixth screen reads the cache.
        await clock.advance(by: .seconds(10))
        let late = client.query(api.role.getConsoleRolesQuery(limit: .variant1(10), nextCursor: "c1"))
        let observingLate = Task { await late.observe() }
        try await waitUntil { late.state.data != nil }
        #expect(transport.requests.count == 1)

        // Other parameters are another key, fetched on its own.
        let other = client.query(api.role.getConsoleRolesQuery(limit: .variant1(20), nextCursor: "c1"))
        let observingOther = Task { await other.observe() }
        try await waitUntil { other.state.data != nil }
        #expect(transport.requests.map(\.queryString) == ["limit=10&next_cursor=c1", "limit=20&next_cursor=c1"])

        for task in observing + [observingLate, observingOther] { task.cancel() }
        await settleHelpers()
    }

    @Test func aGeneratedMutationInvalidatesItsTagsQueries() async throws {
        let clock = HelperClock()
        let transport = ScriptedTransport { request in
            switch (request.method, request.path) {
            case (.post, "/api/v1/console/roles"): .json(201, roleJSON(name: "Guest"))
            case (.get, "/api/v1/console/roles"): .json(200, rolePage(names: ["Support"], nextCursor: nil))
            case (.get, "/api/v1/console/workspaces"): .json(200, #"{"data":[],"meta":{"limit":10,"mode":"cursor","next_cursor":null}}"#)
            default: .json(404, #"{"code":"not_found","message":"No route","status_code":404}"#)
            }
        }
        let api = AcmeConsoleApi(configuration: helperConfiguration(transport))
        let client = QueryClient.onClock(clock)
        let roles = client.query(api.role.getConsoleRolesQuery())
        let workspaces = client.query(api.workspace.getConsoleWorkspacesQuery())
        let observing = [Task { await roles.observe() }, Task { await workspaces.observe() }]
        try await waitUntil { roles.state.data != nil && workspaces.state.data != nil }

        let createRole = client.mutation(api.role.postConsoleRolesMutation())
        let created = try await createRole.perform(PostConsoleRolesBody(name: "Guest", permissions: []))
        #expect(created.name == "Guest")
        try await waitUntil { transport.count(.get, "/api/v1/console/roles") == 2 && !roles.state.isFetching }
        #expect(transport.count(.get, "/api/v1/console/workspaces") == 1, "another tag's read is left alone")

        // The default is the tag; a parameter names other prefixes.
        let touchWorkspaces = client.mutation(api.role.postConsoleRolesMutation(invalidates: [QueryKey("workspace")]))
        _ = try await touchWorkspaces.perform(PostConsoleRolesBody(name: "Guest", permissions: []))
        try await waitUntil { transport.count(.get, "/api/v1/console/workspaces") == 2 && !workspaces.state.isFetching }
        #expect(transport.count(.get, "/api/v1/console/roles") == 2)

        for task in observing { task.cancel() }
        await settleHelpers()
    }

    @Test func aGeneratedInfiniteQueryPagesThroughNextCursor() async throws {
        let clock = HelperClock()
        let transport = ScriptedTransport { request in
            request.queryString.contains("next_cursor=c2")
                ? .json(200, rolePage(names: ["Member"], nextCursor: nil))
                : .json(200, rolePage(names: ["Support"], nextCursor: "c2"))
        }
        let api = AcmeConsoleApi(configuration: helperConfiguration(transport))
        let client = QueryClient.onClock(clock)
        let request = api.role.getConsoleRolesInfiniteQuery(limit: .variant1(1))
        #expect(request.key.description == "role/getConsoleRoles/infinite?limit=1")
        #expect(QueryKey("role", "getConsoleRoles").matches(request.key), "the read's prefix reaches its pages")

        let roles = client.infiniteQuery(request)
        let observing = Task { await roles.observe() }
        try await waitUntil { roles.state.items.count == 1 }
        #expect(roles.state.hasNextPage)
        await roles.fetchNextPage()
        try await waitUntil { roles.state.items.count == 2 }
        #expect(roles.state.items.map(\.name) == ["Support", "Member"])
        #expect(!roles.state.hasNextPage)
        #expect(transport.requests.map(\.queryString) == ["limit=1", "limit=1&next_cursor=c2"])

        observing.cancel()
        await settleHelpers()
    }

    @Test func anUnauthorizedGeneratedQueryEndsTheSessionOnce() async throws {
        let clock = HelperClock()
        let transport = ScriptedTransport { _ in
            .json(401, #"{"code":"access.unauthorized","message":"Sign in again","status_code":401}"#)
        }
        let api = AcmeConsoleApi(configuration: helperConfiguration(transport))
        var expirations = 0
        let client = QueryClient.onClock(clock) { expirations += 1 }
        let roles = client.query(api.role.getConsoleRolesQuery())
        let workspaces = client.query(api.workspace.getConsoleWorkspacesQuery())
        let observing = [Task { await roles.observe() }, Task { await workspaces.observe() }]
        try await waitUntil { roles.state.isFailure && workspaces.state.isFailure }
        await clock.advance(by: .seconds(5))

        #expect(expirations == 1, "two reads ending the session report it once")
        #expect(transport.requests.count == 2, "a session that ended is never retried")
        #expect(roles.state.error?.apiError?.code == QueryClient.sessionEndedCode)

        for task in observing { task.cancel() }
        await settleHelpers()
    }
}

// MARK: Support

/// A transport that answers with `answer`, keeps every request, and (when `held`) holds every
/// answer until `release()`.
private final class ScriptedTransport: HTTPTransport, @unchecked Sendable {
    struct Answer {
        var status: Int
        var body: String

        static func json(_ status: Int, _ body: String) -> Answer { Answer(status: status, body: body) }
    }

    private let lock = NSLock()
    private let answer: @Sendable (HTTPRequest) -> Answer
    private var sent: [HTTPRequest] = []
    private var isHeld: Bool
    private var waiting: [CheckedContinuation<Void, Never>] = []

    init(held: Bool = false, answer: @escaping @Sendable (HTTPRequest) -> Answer) {
        self.isHeld = held
        self.answer = answer
    }

    func send(_ request: HTTPRequest) async throws -> HTTPResponse {
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            let held = lock.withLock { () -> Bool in
                sent.append(request)
                if isHeld { waiting.append(continuation) }
                return isHeld
            }
            if !held { continuation.resume() }
        }
        let answer = answer(request)
        return HTTPResponse(status: answer.status, headers: ["content-type": "application/json"], body: Data(answer.body.utf8))
    }

    /// Answers every held request, and every later one at once.
    func release() {
        let released = lock.withLock { () -> [CheckedContinuation<Void, Never>] in
            isHeld = false
            defer { waiting = [] }
            return waiting
        }
        for continuation in released { continuation.resume() }
    }

    var requests: [HTTPRequest] { lock.withLock { sent } }

    func count(_ method: HTTPMethod, _ path: String) -> Int {
        requests.filter { $0.method == method && $0.path == path }.count
    }
}

/// The client's clock, moved by the test: `sleep` waits until `advance` passes its deadline.
private final class HelperClock: @unchecked Sendable {
    private let lock = NSLock()
    private var elapsed: Duration = .zero
    private var sleepers: [(deadline: Duration, continuation: CheckedContinuation<Void, any Error>)] = []
    private let start = Date(timeIntervalSince1970: 1_795_348_800)

    var now: Date {
        let elapsed = lock.withLock { self.elapsed }
        return start.addingTimeInterval(Double(elapsed.components.seconds) + Double(elapsed.components.attoseconds) / 1e18)
    }

    func sleep(_ duration: Duration) async throws {
        try Task.checkCancellation()
        try await withCheckedThrowingContinuation { continuation in
            lock.withLock { sleepers.append((elapsed + duration, continuation)) }
        }
    }

    @MainActor
    func advance(by duration: Duration) async {
        await settleHelpers()
        let due = lock.withLock { () -> [CheckedContinuation<Void, any Error>] in
            elapsed += duration
            let due = sleepers.filter { $0.deadline <= elapsed }.map(\.continuation)
            sleepers.removeAll { $0.deadline <= elapsed }
            return due
        }
        for continuation in due { continuation.resume() }
        await settleHelpers()
    }
}

extension QueryClient {
    /// A client on `clock`, with no system lifecycle sources.
    fileprivate static func onClock(_ clock: HelperClock, sessionExpired: (@MainActor () -> Void)? = nil) -> QueryClient {
        QueryClient(
            appLifecycle: nil,
            connectivity: nil,
            sessionExpired: sessionExpired,
            now: { clock.now },
            sleep: { try await clock.sleep($0) }
        )
    }
}

private func helperConfiguration(_ transport: ScriptedTransport) -> ClientConfiguration {
    ClientConfiguration(baseURL: URL(string: "https://api.example.com")!, transport: transport)
}

/// Lets every main-actor job that is ready run.
@MainActor
private func settleHelpers() async {
    for _ in 0..<64 { await Task.yield() }
}

/// Waits, in real time and at most two seconds, until `condition` holds: the generated call runs
/// off the main actor, so its answer arrives on its own schedule.
@MainActor
private func waitUntil(_ condition: @MainActor () -> Bool, sourceLocation: SourceLocation = #_sourceLocation) async throws {
    let deadline = ContinuousClock.now + .seconds(2)
    while !condition() {
        guard ContinuousClock.now < deadline else {
            Issue.record("the condition never held", sourceLocation: sourceLocation)
            return
        }
        try await Task.sleep(for: .milliseconds(2))
    }
}

private func roleJSON(name: String) -> String {
    #"{"role_id":"01930f49-1a55-7e20-b6f3-8d2c4e7a1b00","kind":"organization","key":"\#(name.lowercased())","name":"\#(name)","description":null,"permissions":[],"can":{"delete":{"allowed":true,"reason":null},"update":{"allowed":true,"reason":null}}}"#
}

private func rolePage(names: [String], nextCursor: String?) -> String {
    let cursor = nextCursor.map { #""\#($0)""# } ?? "null"
    return #"{"data":[\#(names.map(roleJSON).joined(separator: ","))],"meta":{"limit":10,"mode":"cursor","next_cursor":\#(cursor)}}"#
}
