import Foundation
@testable import MoldaQuery
import MoldaRuntime

/// A clock the test moves by hand. `sleep` waits until `advance` passes its deadline; a
/// cancelled sleep throws at once. Sleepers due at one instant wake in the order they slept.
final class TestClock: @unchecked Sendable {
    private struct Sleeper {
        var id: Int
        var deadline: Duration
        var continuation: CheckedContinuation<Void, any Error>
    }

    let start: Date
    private let lock = NSLock()
    private var elapsedTime: Duration = .zero
    private var sleepers: [Sleeper] = []
    private var nextID = 0

    init(start: Date = Date(timeIntervalSince1970: 1_795_348_800)) {
        self.start = start
    }

    var elapsed: Duration { lock.withLock { elapsedTime } }

    var now: Date { start.addingTimeInterval(elapsed.timeInterval) }

    /// Waits `duration` of this clock's time. Main-actor isolated so a sleeper is registered
    /// before the caller's next step, whatever runs in between.
    @MainActor
    func sleep(_ duration: Duration) async throws {
        let id = lock.withLock { () -> Int in
            nextID += 1
            return nextID
        }
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, any Error>) in
                lock.withLock {
                    if Task.isCancelled {
                        continuation.resume(throwing: CancellationError())
                    } else {
                        sleepers.append(Sleeper(id: id, deadline: elapsedTime + duration, continuation: continuation))
                    }
                }
            }
        } onCancel: {
            let cancelled = lock.withLock { () -> Sleeper? in
                guard let index = sleepers.firstIndex(where: { $0.id == id }) else { return nil }
                return sleepers.remove(at: index)
            }
            cancelled?.continuation.resume(throwing: CancellationError())
        }
    }

    /// Moves the clock to `target`, waking every sleeper due on the way, each instant in turn,
    /// and letting what it starts run before the next.
    @MainActor
    func advance(to target: Duration) async {
        await settle()
        while true {
            let due = lock.withLock { () -> [Sleeper] in
                guard let deadline = sleepers.map(\.deadline).filter({ $0 <= target }).min() else { return [] }
                elapsedTime = max(elapsedTime, deadline)
                let due = sleepers.filter { $0.deadline == deadline }
                sleepers.removeAll { $0.deadline == deadline }
                return due
            }
            guard !due.isEmpty else { break }
            for sleeper in due { sleeper.continuation.resume() }
            await settle()
        }
        lock.withLock { elapsedTime = max(elapsedTime, target) }
        await settle()
    }

    @MainActor
    func advance(by duration: Duration) async {
        await advance(to: elapsed + duration)
    }
}

/// Lets every main-actor job that is ready run, and the jobs those start.
@MainActor
func settle() async {
    for _ in 0..<64 { await Task.yield() }
}

extension QueryClient {
    /// A client on `clock`, with manual lifecycle sources.
    static func testing(
        clock: TestClock,
        staleTime: Duration = .seconds(30),
        gcTime: Duration = .seconds(300),
        retry: QueryRetry = .runtime,
        appLifecycle: ManualAppLifecycle? = nil,
        connectivity: ManualConnectivity? = nil,
        sessionExpired: (@MainActor () -> Void)? = nil
    ) -> QueryClient {
        QueryClient(
            staleTime: staleTime,
            gcTime: gcTime,
            retry: retry,
            appLifecycle: appLifecycle,
            connectivity: connectivity,
            sessionExpired: sessionExpired,
            now: { clock.now },
            sleep: { try await clock.sleep($0) }
        )
    }
}

/// Reads `role/getRole?roleId=1` back into a key: the spelling `QueryKey.description` writes.
func parseKey(_ text: String) -> QueryKey {
    guard !text.isEmpty else { return QueryKey([]) }
    let parts = text.split(separator: "?", maxSplits: 1).map(String.init)
    var parameters: [String: [String]] = [:]
    if parts.count > 1 {
        for pair in parts[1].split(separator: "&") {
            let nameAndValue = pair.split(separator: "=", maxSplits: 1).map(String.init)
            parameters[nameAndValue[0], default: []].append(nameAndValue.count > 1 ? nameAndValue[1] : "")
        }
    }
    return QueryKey(parts[0].split(separator: "/").map(String.init), parameters)
}

/// Counts calls on the main actor.
@MainActor
final class CallCounter {
    private(set) var counts: [String: Int] = [:]

    func next(_ name: String) -> Int {
        counts[name, default: 0] += 1
        return counts[name]!
    }

    func count(_ name: String) -> Int { counts[name] ?? 0 }
}

/// Starts `observe()` in a task the test can cancel.
@MainActor
func startObserving<Value>(_ query: Query<Value>) -> Task<Void, Never> {
    Task { await query.observe() }
}
