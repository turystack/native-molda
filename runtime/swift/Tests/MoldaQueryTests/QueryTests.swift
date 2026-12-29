import Foundation
import Observation
import Testing
@testable import MoldaQuery
import MoldaRuntime

private enum RoleStatus: OpenEnum {
    case active, invited
    case unknown(String)

    static let knownCases: [RoleStatus] = [.active, .invited]

    var rawValue: String {
        switch self {
        case .active: "active"
        case .invited: "invited"
        case .unknown(let rawValue): rawValue
        }
    }

    var labelKey: String {
        switch self {
        case .active: "role.enums.RoleStatus.active"
        case .invited: "role.enums.RoleStatus.invited"
        case .unknown: OpenEnumLabel.unknownKey
        }
    }
}

@Suite("QueryKey")
struct QueryKeyTests {
    @Test func parametersAreWrittenAsTheRequestWritesThem() {
        let key = QueryKey(["role", "listRoles"], [
            "limit": 20,
            "cursor": String?.none,
            "status": [RoleStatus.active, RoleStatus.unknown("gone")],
            "price": 1.0,
            "since": DateTimeFormat.parse("2026-01-01T10:00:00Z")!,
            "owner": Field<String>.null,
            "team": Field<String>.absent,
            "archived": false,
        ])
        #expect(key.parameters == [
            "limit": ["20"],
            "status": ["active", "gone"],
            "price": ["1"],
            "since": ["2026-01-01T10:00:00.000Z"],
            "owner": ["null"],
            "archived": ["false"],
        ])
        #expect(key.description == "role/listRoles?archived=false&limit=20&owner=null&price=1&since=2026-01-01T10:00:00.000Z&status=active&status=gone")
    }

    @Test func twoReadsWithTheSameTextAreOneKey() {
        #expect(QueryKey(["pet", "getPet"], ["petId": 1]) == QueryKey(["pet", "getPet"], ["petId": "1"]))
        #expect(QueryKey(["pet", "listPets"], ["a": 1, "b": 2]) == QueryKey(["pet", "listPets"], ["b": 2, "a": 1]))
        #expect(QueryKey(["pet", "listPets"], ["ids": [1, 2]]) != QueryKey(["pet", "listPets"], ["ids": [2, 1]]))
        #expect(QueryKey(["pet", "listPets"], ["limit": Int?.none]) == QueryKey("pet", "listPets"))
    }

    @Test func aPrefixMatchesByPathAndByEveryGivenParameter() {
        let key = QueryKey(["role", "getRole"], ["roleId": 1, "include": "members"])
        #expect(QueryKey("role").matches(key))
        #expect(QueryKey("role", "getRole").matches(key))
        #expect(QueryKey(["role", "getRole"], ["roleId": 1]).matches(key))
        #expect(!QueryKey(["role", "getRole"], ["roleId": 2]).matches(key))
        #expect(!QueryKey("role", "getRole", "infinite").matches(key))
        #expect(!QueryKey("pet").matches(key))
        #expect(QueryKey("role", "getRole").matches(key.appending("infinite")))
    }
}

@Suite("QueryRetry")
struct QueryRetryTests {
    private func api(_ status: Int, retryAfter: Duration? = nil) -> MoldaError {
        .api(ApiError(status: status, message: "HTTP \(status)", retryAfter: retryAfter))
    }

    @Test func runtimeRetriesOnceWhenAnotherAttemptCanAnswerDifferently() {
        let retry = QueryRetry.runtime
        #expect(retry.wait(after: .network(URLError(.timedOut)), failures: 1) == .milliseconds(1000))
        #expect(retry.wait(after: api(503), failures: 1) == .milliseconds(1000))
        #expect(retry.wait(after: api(500, retryAfter: .seconds(2)), failures: 1) == .seconds(2))
        #expect(retry.wait(after: api(503, retryAfter: .seconds(5)), failures: 1) == .seconds(5))
        #expect(retry.wait(after: api(503, retryAfter: .seconds(6)), failures: 1) == nil)
        #expect(retry.wait(after: api(408), failures: 1) == .milliseconds(1000))
        #expect(retry.wait(after: api(429, retryAfter: .seconds(3)), failures: 1) == .seconds(3))
        #expect(retry.wait(after: api(503), failures: 2) == nil)
        #expect(retry.wait(after: .network(URLError(.timedOut)), failures: 2) == nil)
        for status in [400, 401, 403, 404, 409, 422] {
            #expect(retry.wait(after: api(status), failures: 1) == nil, "status \(status)")
        }
        #expect(retry.wait(after: .decoding(URLError(.cannotDecodeContentData)), failures: 1) == nil)
        #expect(retry.wait(after: .validation([]), failures: 1) == nil)
        #expect(retry.wait(after: .cancelled, failures: 1) == nil)
        #expect(QueryRetry.never.wait(after: api(503), failures: 1) == nil)
    }
}

private struct RolePage: Sendable, Equatable {
    var data: [String]
    var nextCursor: String?
}

@Suite("QueryClient", .serialized)
@MainActor
struct QueryClientTests {
    let clock = TestClock()
    let counter = CallCounter()

    private func rolesRequest(_ roles: [String] = ["admin", "member"], milliseconds: Int = 100) -> QueryRequest<[String]> {
        QueryRequest(key: QueryKey("role", "listRoles")) { [counter, clock] in
            _ = counter.next("roles")
            try await clock.sleep(.milliseconds(milliseconds))
            return roles
        }
    }

    @Test func fiveConcurrentRefetchesAreOneCall() async {
        let client = QueryClient.testing(clock: clock)
        let queries = (0..<5).map { _ in client.query(rolesRequest()) }
        let refetches = queries.map { query in Task { await query.refetch() } }
        await clock.advance(by: .milliseconds(100))
        for refetch in refetches { await refetch.value }
        #expect(counter.count("roles") == 1)
        #expect(queries.allSatisfy { $0.state.data == ["admin", "member"] })
    }

    @Test func selectMapsForOneObserverAndTheCacheKeepsTheAnswer() async {
        let client = QueryClient.testing(clock: clock)
        let roles = client.query(rolesRequest())
        let count = client.query(rolesRequest().select(\.count))
        let observingRoles = startObserving(roles)
        let observingCount = startObserving(count)
        await clock.advance(by: .milliseconds(100))
        #expect(counter.count("roles") == 1)
        #expect(roles.state.data == ["admin", "member"])
        #expect(count.state.data == 2)
        #expect(client.getQueryData(QueryKey("role", "listRoles"), as: [String].self) == ["admin", "member"])
        #expect(client.getQueryData(QueryKey("role", "listRoles"), as: Int.self) == nil)
        observingRoles.cancel()
        observingCount.cancel()
        await settle()
    }

    @Test func aNewRequestOfTheSameKeyIsUsedAtOnce() async {
        let client = QueryClient.testing(clock: clock)
        client.setQueryData(QueryKey("role", "listRoles"), ["admin", "member"])
        let roles = client.query(rolesRequest().select(\.count))
        let observing = startObserving(roles)
        await settle()
        #expect(roles.state.data == 2)
        roles.update(request: rolesRequest(["owner"]).select { $0.count * 10 })
        #expect(roles.state.data == 20)
        await clock.advance(by: .milliseconds(1))
        let refetching = Task { await roles.refetch() }
        await clock.advance(by: .milliseconds(100))
        await refetching.value
        #expect(roles.state.data == 10)
        observing.cancel()
        await settle()
    }

    @Test func updateQueryDataChangesWhatEveryObserverShows() async {
        let client = QueryClient.testing(clock: clock)
        client.setQueryData(QueryKey("role", "listRoles"), ["admin"])
        let roles = client.query(rolesRequest())
        client.updateQueryData(QueryKey("role", "listRoles"), as: [String].self) { ($0 ?? []) + ["guest"] }
        #expect(roles.state.data == ["admin", "guest"])
        client.updateQueryData(QueryKey("role", "listRoles"), as: [String].self) { _ in nil }
        #expect(roles.state.data == ["admin", "guest"])
        #expect(roles.state.dataUpdatedAt == clock.now)
    }

    @Test func anOptimisticUpdateRollsBackWhenTheWriteFails() async {
        let client = QueryClient.testing(clock: clock)
        let key = QueryKey("role", "listRoles")
        client.setQueryData(key, ["admin"])
        let create = client.mutation(
            MutationRequest<String, String> { [clock] _ in
                try await clock.sleep(.milliseconds(100))
                throw MoldaError.api(ApiError(status: 409, code: "role.exists", message: "Exists"))
            },
            invalidates: [QueryKey("role")],
            onMutate: { name in
                client.cancel(key)
                let snapshot = client.snapshot(key)
                client.updateQueryData(key, as: [String].self) { ($0 ?? []) + [name] }
                return snapshot
            },
            onError: { _, _, snapshot in client.restore(snapshot) }
        )
        let sending = Task { () -> MoldaError? in
            do throws(MoldaError) {
                try await create.perform("guest")
                return nil
            } catch {
                return error
            }
        }
        await settle()
        #expect(client.getQueryData(key, as: [String].self) == ["admin", "guest"])
        #expect(create.state.status == .pending)
        #expect(create.state.input == "guest")
        await clock.advance(by: .milliseconds(100))
        #expect(await sending.value?.apiError?.code == "role.exists")
        #expect(client.getQueryData(key, as: [String].self) == ["admin"])
        #expect(create.state.status == .failure)
        create.reset()
        #expect(create.state.status == .idle)
    }

    @Test func aWriteHandsItsAnswerToOnSuccess() async throws {
        let client = QueryClient.testing(clock: clock)
        var answered: [String] = []
        let create = client.mutation(
            MutationRequest<String, String> { "created \($0)" },
            onSuccess: { output, _ in answered.append(output) }
        )
        let output = try await create.perform("guest")
        #expect(output == "created guest")
        #expect(answered == ["created guest"])
        #expect(create.state.data == "created guest")
    }

    @Test func pagesFlattenIntoItems() async {
        let client = QueryClient.testing(clock: clock)
        let pages = ["": RolePage(data: ["a", "b"], nextCursor: "2"), "2": RolePage(data: ["c"], nextCursor: nil)]
        let roles = client.infiniteQuery(InfiniteQueryRequest(
            key: QueryKey("role", "listRoles", "infinite"),
            fetch: { [counter] cursor in
                _ = counter.next("pages")
                return pages[cursor ?? ""]!
            },
            nextCursor: \.nextCursor,
            items: \.data
        ))
        let observing = Task { await roles.observe() }
        await settle()
        #expect(roles.state.items == ["a", "b"])
        #expect(roles.state.hasNextPage)
        await roles.fetchNextPage()
        #expect(roles.state.items == ["a", "b", "c"])
        #expect(!roles.state.hasNextPage)
        await roles.fetchNextPage()
        #expect(counter.count("pages") == 2)
        #expect(client.getQueryData(QueryKey("role", "listRoles", "infinite"), as: InfinitePages<RolePage>.self)?.cursors == [nil, "2"])
        observing.cancel()
        await settle()
    }

    @Test func prefetchFillsTheCacheOnceAndJoinsAFetchInFlight() async {
        let client = QueryClient.testing(clock: clock)
        let first = Task { await client.prefetch(rolesRequest()) }
        let second = Task { await client.prefetch(rolesRequest()) }
        await clock.advance(by: .milliseconds(100))
        await first.value
        await second.value
        await client.prefetch(rolesRequest())
        #expect(counter.count("roles") == 1)
        let roles = client.query(rolesRequest())
        let observing = startObserving(roles)
        await settle()
        #expect(counter.count("roles") == 1)
        #expect(roles.state.data == ["admin", "member"])
        observing.cancel()
        await settle()
    }

    @Test func theFetchSeesItsCancellationWhenTheLastObserverLeaves() async {
        let client = QueryClient.testing(clock: clock)
        var cancelled = false
        let roles = client.query(QueryRequest(key: QueryKey("role", "listRoles")) { [clock] () -> [String] in
            do {
                try await clock.sleep(.seconds(1))
            } catch {
                cancelled = true
                throw error
            }
            return []
        })
        let observing = startObserving(roles)
        await settle()
        #expect(roles.state.isFetching)
        observing.cancel()
        await settle()
        #expect(cancelled)
        #expect(!roles.state.isFetching)
        #expect(roles.state.status == .pending)
        #expect(roles.state.error == nil)
    }

    @Test func stateChangesReachObservationTracking() async {
        let client = QueryClient.testing(clock: clock)
        let roles = client.query(rolesRequest())
        let changed = ChangeFlag()
        withObservationTracking {
            _ = roles.state.data
        } onChange: {
            changed.set()
        }
        client.setQueryData(QueryKey("role", "listRoles"), ["owner"])
        #expect(changed.isSet)
        #expect(roles.state.data == ["owner"])
    }

    @Test func aSessionThatEndedIsReportedOnceAcrossReadsAndWrites() async {
        var reported = 0
        let client = QueryClient.testing(clock: clock, sessionExpired: { reported += 1 })
        let unauthorized = MoldaError.api(ApiError(status: 401, code: QueryClient.sessionEndedCode, message: "Expired"))
        let reads = (0..<3).map { index in
            client.query(QueryRequest<String>(key: QueryKey(["read"], ["index": index])) { throw unauthorized })
        }
        let observing = reads.map(startObserving)
        let write = client.mutation(MutationRequest<String, String> { _ in throw unauthorized })
        write.mutate("x")
        await settle()
        #expect(reported == 1)
        #expect(reads.allSatisfy { $0.state.error?.apiError?.code == QueryClient.sessionEndedCode })
        #expect(write.state.status == .failure)
        for task in observing { task.cancel() }
        await settle()
    }

    @Test func everyStreamOfAManualSourceHearsTheEvent() async {
        let lifecycle = ManualAppLifecycle()
        let first = lifecycle.foregrounds.makeAsyncIterator()
        let second = lifecycle.foregrounds.makeAsyncIterator()
        lifecycle.enteredForeground()
        var firstIterator = first
        var secondIterator = second
        #expect(await firstIterator.next() != nil)
        #expect(await secondIterator.next() != nil)
    }
}

/// Set once from Observation's `onChange`, which may run on any thread.
private final class ChangeFlag: @unchecked Sendable {
    private let lock = NSLock()
    private var value = false
    func set() { lock.withLock { value = true } }
    var isSet: Bool { lock.withLock { value } }
}
