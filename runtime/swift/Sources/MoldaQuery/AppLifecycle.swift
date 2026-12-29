import Foundation

/// Tells the client when the app comes back to the foreground, so it refetches what went stale
/// while it was away, and when it goes to the background, so a realtime connection closes. Each
/// read of `foregrounds` or `backgrounds` is a new stream.
public protocol AppLifecycle: Sendable {
    var foregrounds: AsyncStream<Void> { get }
    /// The app went to the background. A source that cannot tell keeps the default: a stream that
    /// ends at once, so nothing ever closes on its account.
    var backgrounds: AsyncStream<Void> { get }
}

extension AppLifecycle {
    public var backgrounds: AsyncStream<Void> { AsyncStream { $0.finish() } }
}

/// Tells the client when the connection comes back after it was lost.
public protocol Connectivity: Sendable {
    var reconnections: AsyncStream<Void> { get }
}

/// A source of events pushed by hand: tests, and an app that hears about them elsewhere.
public final class ManualAppLifecycle: AppLifecycle, @unchecked Sendable {
    private let broadcast = Broadcast()
    private let backgroundBroadcast = Broadcast()

    public init() {}

    public var foregrounds: AsyncStream<Void> { broadcast.stream() }

    public var backgrounds: AsyncStream<Void> { backgroundBroadcast.stream() }

    /// The app came back to the foreground.
    public func enteredForeground() { broadcast.send() }

    /// The app went to the background.
    public func enteredBackground() { backgroundBroadcast.send() }
}

/// A connectivity pushed by hand: tests, and an app that watches the network itself.
public final class ManualConnectivity: Connectivity, @unchecked Sendable {
    private let broadcast = Broadcast()

    public init() {}

    public var reconnections: AsyncStream<Void> { broadcast.stream() }

    /// The connection came back.
    public func reconnected() { broadcast.send() }
}

/// One event to every stream handed out, under a lock.
final class Broadcast: @unchecked Sendable {
    private let lock = NSLock()
    private var continuations: [UUID: AsyncStream<Void>.Continuation] = [:]

    func stream() -> AsyncStream<Void> {
        AsyncStream { continuation in
            let id = UUID()
            lock.withLock { continuations[id] = continuation }
            continuation.onTermination = { [weak self] _ in
                guard let self else { return }
                _ = self.lock.withLock { self.continuations.removeValue(forKey: id) }
            }
        }
    }

    func send() {
        let targets = lock.withLock { Array(continuations.values) }
        for continuation in targets { continuation.yield() }
    }
}

#if canImport(UIKit)
import UIKit

/// The app's own foreground and background events: `UIApplication.willEnterForegroundNotification`
/// and `UIApplication.didEnterBackgroundNotification`.
public struct SystemAppLifecycle: AppLifecycle {
    public init() {}

    public var foregrounds: AsyncStream<Void> { Self.events(UIApplication.willEnterForegroundNotification) }

    public var backgrounds: AsyncStream<Void> { Self.events(UIApplication.didEnterBackgroundNotification) }

    private static func events(_ name: Notification.Name) -> AsyncStream<Void> {
        AsyncStream { continuation in
            let observer = NotificationCenter.default.addObserver(forName: name, object: nil, queue: nil) { _ in
                continuation.yield()
            }
            let token = ObserverToken(observer)
            continuation.onTermination = { _ in NotificationCenter.default.removeObserver(token.observer) }
        }
    }
}

/// Holds an observer token across the `@Sendable` termination handler.
private final class ObserverToken: @unchecked Sendable {
    let observer: any NSObjectProtocol
    init(_ observer: any NSObjectProtocol) { self.observer = observer }
}
#endif

#if canImport(Network)
import Network

/// The device's connection, from `NWPathMonitor`: an event each time a path is satisfied again
/// after it was not.
public struct SystemConnectivity: Connectivity {
    public init() {}

    public var reconnections: AsyncStream<Void> {
        AsyncStream { continuation in
            let monitor = NWPathMonitor()
            let state = PathState()
            monitor.pathUpdateHandler = { path in
                if state.update(isSatisfied: path.status == .satisfied) { continuation.yield() }
            }
            monitor.start(queue: DispatchQueue(label: "com.turystack.molda.query.connectivity"))
            continuation.onTermination = { _ in monitor.cancel() }
        }
    }
}

/// Whether the last path was lost, so only a return counts.
private final class PathState: @unchecked Sendable {
    private let lock = NSLock()
    private var wasLost = false

    /// Records the path; `true` when it came back after it was lost.
    func update(isSatisfied: Bool) -> Bool {
        lock.withLock {
            defer { wasLost = !isSatisfied }
            return isSatisfied && wasLost
        }
    }
}
#endif
