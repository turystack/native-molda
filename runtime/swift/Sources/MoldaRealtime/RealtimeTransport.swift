import Foundation

/// Opens WebSocket connections for `RealtimeClient`. `URLSessionWebSocketTransport` is the
/// default; `ManualRealtimeTransport` stands in for the server in tests and previews.
public protocol RealtimeTransport: Sendable {
    /// Opens `url`, offering `protocols` as `Sec-WebSocket-Protocol`. The handshake may finish
    /// later: a refused one makes the first `send` or `receive` throw.
    func connect(url: URL, protocols: [String]) async throws -> any RealtimeConnection
}

/// One open WebSocket: text frames out and in.
public protocol RealtimeConnection: Sendable {
    func send(_ text: String) async throws
    /// The next text frame; throws once the connection is closed or lost.
    func receive() async throws -> String
    /// Closes it; a `receive` waiting throws.
    func close()
}

/// Why a transport gave up.
public enum RealtimeTransportError: Error, Hashable, Sendable {
    /// The connection is closed.
    case closed
    /// The server refused the upgrade with this HTTP status (401 or 403: the authorization).
    case handshakeRejected(status: Int)
}

/// `URLSessionWebSocketTask`, which offers the subprotocols as `Sec-WebSocket-Protocol`.
public struct URLSessionWebSocketTransport: RealtimeTransport {
    public let session: URLSession

    public init(session: URLSession = .shared) {
        self.session = session
    }

    public func connect(url: URL, protocols: [String]) async throws -> any RealtimeConnection {
        let task = session.webSocketTask(with: url, protocols: protocols)
        task.resume()
        return URLSessionWebSocketConnection(task: task)
    }
}

final class URLSessionWebSocketConnection: RealtimeConnection, @unchecked Sendable {
    private let task: URLSessionWebSocketTask

    init(task: URLSessionWebSocketTask) {
        self.task = task
    }

    func send(_ text: String) async throws {
        do {
            try await task.send(.string(text))
        } catch {
            throw rejection() ?? error
        }
    }

    func receive() async throws -> String {
        do {
            switch try await task.receive() {
            case .string(let text): return text
            case .data(let data): return String(decoding: data, as: UTF8.self)
            @unknown default: return ""
            }
        } catch {
            throw rejection() ?? error
        }
    }

    func close() {
        task.cancel(with: .normalClosure, reason: nil)
    }

    /// A refused upgrade, read from the handshake's answer.
    private func rejection() -> RealtimeTransportError? {
        guard let status = (task.response as? HTTPURLResponse)?.statusCode, status == 401 || status == 403 else { return nil }
        return .handshakeRejected(status: status)
    }
}

/// A transport the test plays the server on: every `connect` makes a `ManualRealtimeConnection`
/// (or throws the next of `failures`), whose frames the test reads and answers.
public final class ManualRealtimeTransport: RealtimeTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var opened: [ManualRealtimeConnection] = []
    private var queuedFailures: [any Error] = []

    public init() {}

    /// Every connection opened, in order.
    public var connections: [ManualRealtimeConnection] { lock.withLock { opened } }

    /// The next `connect` throws `error` (one per call).
    public func failNextConnect(with error: any Error = RealtimeTransportError.closed) {
        lock.withLock { queuedFailures.append(error) }
    }

    public func connect(url: URL, protocols: [String]) async throws -> any RealtimeConnection {
        try lock.withLock {
            if !queuedFailures.isEmpty { throw queuedFailures.removeFirst() }
            let connection = ManualRealtimeConnection(url: url, protocols: protocols)
            opened.append(connection)
            return connection
        }
    }
}

/// One connection of `ManualRealtimeTransport`: what the client sent, and what the test delivers.
public final class ManualRealtimeConnection: RealtimeConnection, @unchecked Sendable {
    public let url: URL
    public let protocols: [String]
    private let lock = NSLock()
    private var inbox: [String] = []
    private var waiter: CheckedContinuation<String, any Error>?
    private var closed = false
    private var sentFrames: [String] = []

    init(url: URL, protocols: [String]) {
        self.url = url
        self.protocols = protocols
    }

    /// Every frame the client sent, in order.
    public var sent: [String] { lock.withLock { sentFrames } }

    /// Whether the client (or the test) closed it.
    public var isClosed: Bool { lock.withLock { closed } }

    public func send(_ text: String) async throws {
        try lock.withLock {
            guard !closed else { throw RealtimeTransportError.closed }
            sentFrames.append(text)
        }
    }

    public func receive() async throws -> String {
        try await withCheckedThrowingContinuation { continuation in
            lock.withLock {
                if !inbox.isEmpty {
                    continuation.resume(returning: inbox.removeFirst())
                } else if closed {
                    continuation.resume(throwing: RealtimeTransportError.closed)
                } else {
                    waiter = continuation
                }
            }
        }
    }

    public func close() {
        let waiting = lock.withLock { () -> CheckedContinuation<String, any Error>? in
            closed = true
            defer { waiter = nil }
            return waiter
        }
        waiting?.resume(throwing: RealtimeTransportError.closed)
    }

    /// The server sends `text`.
    public func deliver(_ text: String) {
        let waiting = lock.withLock { () -> CheckedContinuation<String, any Error>? in
            guard !closed else { return nil }
            guard let waiter else {
                inbox.append(text)
                return nil
            }
            self.waiter = nil
            return waiter
        }
        waiting?.resume(returning: text)
    }

    /// The server accepts the connection: `connection_ack` with `connectionTimeoutMs`.
    public func acknowledge(connectionTimeoutMs: Int = 300_000) {
        deliver(#"{"type":"connection_ack","connectionTimeoutMs":\#(connectionTimeoutMs)}"#)
    }

    /// The connection is lost (the network dropped, the server closed it).
    public func drop() {
        close()
    }
}
