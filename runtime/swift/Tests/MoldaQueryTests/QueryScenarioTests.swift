import Foundation
import Testing
@testable import MoldaQuery
import MoldaRuntime

// The timelines in `molda/conformance/query-scenarios.json` and `query-persistence.json`, which
// the Kotlin runtime replays too: a disagreement between the two is a failure here or there,
// named after the scenario.

private let conformanceDirectory = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .appendingPathComponent("../../conformance")
    .standardizedFileURL

struct ScenarioFile: Decodable, Sendable {
    struct Client: Decodable, Sendable {
        var staleTimeMilliseconds: Int
        var gcTimeMilliseconds: Int
    }

    var start: String
    var client: Client
    /// Every client of the file persists, with these options (`query-persistence.json`).
    var persistence: PersistenceOptions?
    var scenarios: [Scenario]

    static let shared = load("query-scenarios.json")
    static let persistence = load("query-persistence.json")

    private static func load(_ name: String) -> ScenarioFile {
        let url = conformanceDirectory.appendingPathComponent(name)
        do {
            return try JSONDecoder().decode(ScenarioFile.self, from: Data(contentsOf: url))
        } catch {
            fatalError("Cannot read \(url.path): \(error)")
        }
    }
}

/// `buster`, `maxAgeMilliseconds`, `throttleMilliseconds`, `skip` (key prefixes `shouldPersist`
/// refuses); a scenario's own replace what they name.
struct PersistenceOptions: Decodable, Sendable {
    var buster: String?
    var maxAgeMilliseconds: Int?
    var throttleMilliseconds: Int?
    var skip: [String]?

    func replacing(with other: PersistenceOptions?) -> PersistenceOptions {
        PersistenceOptions(
            buster: other?.buster ?? buster,
            maxAgeMilliseconds: other?.maxAgeMilliseconds ?? maxAgeMilliseconds,
            throttleMilliseconds: other?.throttleMilliseconds ?? throttleMilliseconds,
            skip: other?.skip ?? skip
        )
    }

    func persistence(into store: MemoryQueryCacheStore) -> QueryPersistence {
        let skipped = (skip ?? []).map(parseKey)
        return QueryPersistence(
            store: store,
            buster: buster ?? "",
            maxAge: .milliseconds(maxAgeMilliseconds ?? 86_400_000),
            throttle: .milliseconds(throttleMilliseconds ?? 1000),
            shouldPersist: { key in !skipped.contains { $0.matches(key) } }
        )
    }
}

struct Scenario: Decodable, Sendable, CustomTestStringConvertible {
    var name: String
    var onSessionExpired: String?
    var fetches: [String: [Outcome]]?
    var persistence: PersistenceOptions?
    var events: [Event]

    var testDescription: String { name }

    enum CodingKeys: String, CodingKey {
        case name, onSessionExpired, fetches, persistence, events
    }

    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        name = try container.decode(String.self, forKey: .name)
        onSessionExpired = try container.decodeIfPresent(String.self, forKey: .onSessionExpired)
        fetches = try container.decodeIfPresent([String: [Outcome]].self, forKey: .fetches)
        persistence = try container.decodeIfPresent(PersistenceOptions.self, forKey: .persistence)
        // `store: null` (no store) and no `store` at all (nothing to check) differ: read each event's keys too.
        let raw = try container.decode([JSONValue].self, forKey: .events)
        events = try container.decode([Event].self, forKey: .events)
        for index in events.indices {
            guard case .object(let fields) = raw[index] else { continue }
            events[index].expectedStore = fields["store"]
        }
    }
}

struct Outcome: Decodable, Sendable {
    var milliseconds: Int?
    var failure: String?
    var status: Int?
    var code: String?
    var retryAfterSeconds: Int?

    var error: MoldaError? {
        switch failure {
        case "network": .network(URLError(.notConnectedToInternet))
        case "api":
            .api(ApiError(status: status ?? 500, code: code, message: "HTTP \(status ?? 500)", retryAfter: retryAfterSeconds.map { .seconds($0) }))
        default: nil
        }
    }
}

struct Options: Decodable, Sendable {
    var staleTimeMilliseconds: Int?
    var enabled: Bool?
    var refetchIntervalMilliseconds: Int?
    var keepPrevious: Bool?
    var placeholder: String?
    var retry: String?
    var refetchOnForeground: Bool?

    var queryOptions: QueryOptions<String> {
        QueryOptions(
            enabled: enabled ?? true,
            staleTime: staleTimeMilliseconds.map { .milliseconds($0) },
            refetchInterval: refetchIntervalMilliseconds.map { .milliseconds($0) },
            keepPrevious: keepPrevious ?? false,
            placeholder: placeholder,
            retry: scenarioRetry,
            refetchOnForeground: refetchOnForeground ?? true
        )
    }

    /// `never`, or `everyFailure`: 1000 ms after each of the first three failures, whatever the error.
    var scenarioRetry: QueryRetry? {
        switch retry {
        case "never": .never
        case "everyFailure": QueryRetry { _, failures in failures <= 3 ? .milliseconds(1000) : nil }
        default: nil
        }
    }

    var infiniteOptions: QueryOptions<InfinitePages<String>> {
        QueryOptions(
            enabled: enabled ?? true,
            staleTime: staleTimeMilliseconds.map { .milliseconds($0) },
            refetchInterval: refetchIntervalMilliseconds.map { .milliseconds($0) },
            retry: scenarioRetry,
            refetchOnForeground: refetchOnForeground ?? true
        )
    }
}

struct Event: Decodable, Sendable {
    struct Optimistic: Decodable, Sendable {
        var key: String
        var data: String
    }

    var at: Int
    var action: String
    var observer: String?
    var key: String?
    var options: Options?
    var data: String?
    var pageCount: Int?
    var mutation: String?
    var milliseconds: Int?
    var failure: String?
    var status: Int?
    var code: String?
    var optimistic: Optimistic?
    var invalidates: [String]?
    // expect
    var calls: [String: Int]?
    var mutationCalls: [String: Int]?
    var sessionExpired: Int?
    var observers: [String: [String: JSONValue]]?
    var cache: [String: [String: JSONValue]?]?
    var mutations: [String: [String: JSONValue]]?
    // persistence
    var storeText: String?
    var restore: Bool?
    var restoredCount: Int?
    var inspect: [String]?
    /// `store` as written in the event, `.null` included: set by `Scenario`, never decoded here.
    var expectedStore: JSONValue?

    enum CodingKeys: String, CodingKey {
        case at, action = "do", observer, key, options, data, pageCount, mutation, milliseconds, failure, status, code
        case optimistic, invalidates, calls, mutationCalls, sessionExpired, observers, cache, mutations
        case storeText, restore, restoredCount, inspect
    }

    var outcome: Outcome {
        Outcome(milliseconds: milliseconds, failure: failure, status: status, code: code)
    }
}

/// How an error reads in the scenarios: `network`, `decoding`, `<status>` and its code.
func scenarioText(_ error: MoldaError?) -> JSONValue {
    guard let error else { return .null }
    switch error {
    case .api(let apiError): return .string("\(apiError.status)" + (apiError.code.map { " \($0)" } ?? ""))
    case .network: return .string("network")
    case .decoding: return .string("decoding")
    case .validation: return .string("validation")
    case .cancelled: return .string("cancelled")
    }
}

/// Plays one scenario against a real `QueryClient` on a `TestClock`.
@MainActor
final class ScenarioPlayer {
    let scenario: Scenario
    let clock = TestClock()
    let lifecycle = ManualAppLifecycle()
    let connectivity = ManualConnectivity()
    let counter = CallCounter()
    let store = MemoryQueryCacheStore()
    let persistenceOptions: PersistenceOptions?
    let file: ScenarioFile
    var sessionExpiredCount = 0
    var restoredCount = 0
    var client: QueryClient!
    var queries: [String: Query<String>] = [:]
    var infiniteQueries: [String: InfiniteQuery<String, String>] = [:]
    var mutations: [String: Mutation<String, String>] = [:]
    var observing: [String: Task<Void, Never>] = [:]
    var performing: [String: Task<Void, Never>] = [:]

    init(scenario: Scenario, file: ScenarioFile) {
        self.scenario = scenario
        self.file = file
        self.persistenceOptions = file.persistence.map { $0.replacing(with: scenario.persistence) }
        client = makeClient()
    }

    private func makeClient() -> QueryClient {
        let scenario = scenario
        let clock = clock
        return QueryClient(
            staleTime: .milliseconds(file.client.staleTimeMilliseconds),
            gcTime: .milliseconds(file.client.gcTimeMilliseconds),
            appLifecycle: lifecycle,
            connectivity: connectivity,
            sessionExpired: { [weak self] in
                guard let self else { return }
                self.sessionExpiredCount += 1
                if scenario.onSessionExpired == "clear" { self.client.clear() }
            },
            persistence: persistenceOptions?.persistence(into: store),
            now: { clock.now },
            sleep: { try await clock.sleep($0) }
        )
    }

    func run() async {
        await settle()
        for event in scenario.events {
            await clock.advance(to: .milliseconds(event.at))
            await apply(event)
            await settle()
            if event.action == "expect" { await check(event) }
        }
        for task in observing.values { task.cancel() }
        await settle()
    }

    /// The process ends: every observer and write stops, the client goes with all it had pending,
    /// and a new one starts over the same store.
    private func restart(restoring: Bool) async {
        for task in observing.values { task.cancel() }
        for task in performing.values { task.cancel() }
        observing = [:]
        performing = [:]
        queries = [:]
        infiniteQueries = [:]
        mutations = [:]
        await settle()
        client = makeClient()
        if restoring { restoredCount = await client.restorePersisted() }
    }

    private func outcome(for key: String, call: Int) -> Outcome {
        let outcomes = scenario.fetches?[key] ?? []
        return call <= outcomes.count ? outcomes[call - 1] : Outcome()
    }

    private func request(_ keyText: String) -> QueryRequest<String> {
        let key = parseKey(keyText)
        #expect(key.description == keyText, "key \(keyText) reads back as \(key)")
        return QueryRequest(key: key) { [counter, clock, weak self] in
            let call = counter.next(keyText)
            let outcome = self?.outcome(for: keyText, call: call) ?? Outcome()
            try await clock.sleep(.milliseconds(outcome.milliseconds ?? 100))
            if let error = outcome.error { throw error }
            return "\(keyText)#\(call)"
        }
    }

    private func infiniteRequest(_ keyText: String, pageCount: Int) -> InfiniteQueryRequest<String, String> {
        InfiniteQueryRequest(
            key: parseKey(keyText),
            fetch: { [counter, clock, weak self] cursor in
                let call = counter.next(keyText)
                let outcome = self?.outcome(for: keyText, call: call) ?? Outcome()
                try await clock.sleep(.milliseconds(outcome.milliseconds ?? 100))
                if let error = outcome.error { throw error }
                return "\(keyText)@\(cursor ?? "0")#\(call)"
            },
            nextCursor: { page in
                let index = Int(page.split(separator: "@").last!.split(separator: "#").first!)!
                return index + 1 < pageCount ? "\(index + 1)" : nil
            },
            items: { [$0] }
        )
    }

    private func apply(_ event: Event) async {
        switch event.action {
        case "writeStore":
            let data: Data? = if let text = event.storeText {
                Data(text.utf8)
            } else {
                try? JSONEncoder().encode(event.expectedStore ?? .null)
            }
            if let data { try? await store.write(data) }
        case "restart":
            await restart(restoring: event.restore ?? true)
        case "restore":
            restoredCount = await client.restorePersisted()
        case "persistNow":
            await client.persistNow()
        case "observe":
            let name = event.observer!
            if let existing = queries[name], let key = event.key {
                #expect(existing.request.key == parseKey(key), "observer \(name) observes again with another key")
            }
            let query = queries[name] ?? client.query(request(event.key!), options: event.options?.queryOptions ?? .init())
            queries[name] = query
            observing[name] = startObserving(query)
        case "observeInfinite":
            let name = event.observer!
            let query = client.infiniteQuery(infiniteRequest(event.key!, pageCount: event.pageCount!), options: event.options?.infiniteOptions ?? .init())
            infiniteQueries[name] = query
            observing[name] = Task { await query.observe() }
        case "stop":
            observing.removeValue(forKey: event.observer!)?.cancel()
        case "refetch":
            let query = queries[event.observer!]!
            Task { await query.refetch() }
        case "update":
            queries[event.observer!]!.update(
                request: event.key.map(request),
                options: event.options?.queryOptions
            )
        case "fetchNextPage":
            let query = infiniteQueries[event.observer!]!
            Task { await query.fetchNextPage() }
        case "setData":
            client.setQueryData(parseKey(event.key!), event.data!)
        case "invalidate":
            client.invalidate(parseKey(event.key!))
        case "cancel":
            client.cancel(parseKey(event.key!))
        case "foreground":
            lifecycle.enteredForeground()
        case "reconnect":
            connectivity.reconnected()
        case "clear":
            client.clear()
        case "mutate":
            mutation(for: event).mutate("input")
        case "perform":
            let mutation = mutation(for: event)
            performing[event.mutation!] = Task { _ = try? await mutation.perform("input") }
        case "cancelPerform":
            performing.removeValue(forKey: event.mutation!)?.cancel()
        case "expect":
            break
        default:
            Issue.record("Unknown event \(event.action)")
        }
    }

    private func mutation(for event: Event) -> Mutation<String, String> {
        let name = event.mutation!
        let outcome = event.outcome
        let mutationRequest = MutationRequest<String, String> { [counter, clock] _ in
            let call = counter.next("mutation:" + name)
            try await clock.sleep(.milliseconds(outcome.milliseconds ?? 100))
            if let error = outcome.error { throw error }
            return "\(name)#\(call)"
        }
        let client = client!
        let optimistic = event.optimistic
        let mutation = mutations[name] ?? client.mutation(
            mutationRequest,
            invalidates: (event.invalidates ?? []).map(parseKey),
            onMutate: { _ -> QuerySnapshot? in
                guard let optimistic else { return nil }
                let key = parseKey(optimistic.key)
                client.cancel(key)
                let snapshot = client.snapshot(key)
                client.setQueryData(key, optimistic.data)
                return snapshot
            },
            onError: { _, _, snapshot in
                if let snapshot { client.restore(snapshot) }
            }
        )
        mutations[name] = mutation
        return mutation
    }

    private func check(_ event: Event) async {
        let at = "\(scenario.name) at \(event.at)"
        if let expected = event.expectedStore {
            let stored = await store.data.map { (try? JSONDecoder().decode(JSONValue.self, from: $0)) ?? .string("unreadable") } ?? .null
            #expect(stored == expected, "store, \(at)")
        }
        if let expected = event.restoredCount {
            #expect(restoredCount == expected, "restorePersisted(), \(at)")
        }
        if let expected = event.inspect {
            #expect(client.inspect().lines == expected, "inspect(), \(at)")
        }
        for (key, expected) in event.calls ?? [:] {
            #expect(counter.count(key) == expected, "calls of \(key), \(at)")
        }
        for (name, expected) in event.mutationCalls ?? [:] {
            #expect(counter.count("mutation:" + name) == expected, "calls of mutation \(name), \(at)")
        }
        if let expected = event.sessionExpired {
            #expect(sessionExpiredCount == expected, "sessionExpired, \(at)")
        }
        for (name, expected) in event.observers ?? [:] {
            if let query = queries[name] {
                let state = query.state
                compare(expected, [
                    "status": .string(state.status.rawValue),
                    "isFetching": .bool(state.isFetching),
                    "isPlaceholder": .bool(state.isPlaceholder),
                    "data": state.data.map(JSONValue.string) ?? .null,
                    "error": scenarioText(state.error),
                ], "observer \(name), \(at)")
            } else if let query = infiniteQueries[name] {
                let state = query.state
                compare(expected, [
                    "status": .string(state.status.rawValue),
                    "isFetching": .bool(state.isFetching),
                    "isFetchingNextPage": .bool(state.isFetchingNextPage),
                    "hasNextPage": .bool(state.hasNextPage),
                    "pages": .array(state.pages.map(JSONValue.string)),
                    "error": scenarioText(state.error),
                ], "observer \(name), \(at)")
            } else {
                Issue.record("No observer \(name), \(at)")
            }
        }
        for (key, expected) in event.cache ?? [:] {
            let state = client.getQueryState(parseKey(key), as: String.self)
            guard let expected else {
                #expect(state == nil, "\(key) is not cached, \(at)")
                continue
            }
            guard let state else {
                Issue.record("\(key) is cached, \(at)")
                continue
            }
            compare(expected, [
                "status": .string(state.status.rawValue),
                "isFetching": .bool(state.isFetching),
                "data": state.data.map(JSONValue.string) ?? .null,
            ], "cache \(key), \(at)")
        }
        for (name, expected) in event.mutations ?? [:] {
            guard let state = mutations[name]?.state else {
                Issue.record("No mutation \(name), \(at)")
                continue
            }
            compare(expected, [
                "status": .string(state.status.rawValue),
                "data": state.data.map(JSONValue.string) ?? .null,
                "error": scenarioText(state.error),
            ], "mutation \(name), \(at)")
        }
    }

    private func compare(_ expected: [String: JSONValue], _ actual: [String: JSONValue], _ place: String) {
        for (field, value) in expected {
            guard let actualValue = actual[field] else {
                Issue.record("No field \(field) for \(place)")
                continue
            }
            #expect(actualValue == value, "\(field) of \(place)")
        }
    }
}

@Suite("Query scenarios", .serialized)
@MainActor
struct QueryScenarioTests {
    @Test(arguments: ScenarioFile.shared.scenarios)
    func scenario(_ scenario: Scenario) async {
        await ScenarioPlayer(scenario: scenario, file: ScenarioFile.shared).run()
    }

    @Test(arguments: ScenarioFile.persistence.scenarios)
    func persistenceScenario(_ scenario: Scenario) async {
        await ScenarioPlayer(scenario: scenario, file: ScenarioFile.persistence).run()
    }
}
