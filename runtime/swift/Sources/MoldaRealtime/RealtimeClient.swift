import Foundation
import MoldaQuery
import MoldaRuntime
import Observation

/// Where the realtime connection stands.
public enum RealtimeConnectionState: String, Hashable, Sendable {
    /// Not connected, and not trying: before `connect()`, after `disconnect()`, and while the app
    /// is in the background.
    case disconnected
    /// Opening the first connection since `connect()`.
    case connecting
    /// Open and acknowledged.
    case connected
    /// The connection was lost (or the app came back): opening it again, waiting between tries.
    case reconnecting
}

/// Where one channel's subscription stands.
public enum RealtimeSubscriptionState: Hashable, Sendable {
    /// Waiting for the connection, or for the server's answer.
    case pending
    /// The server confirmed it: its events arrive.
    case active
    /// The server refused it. It is not tried again on its own: a new `subscribe` to the channel
    /// (the screen opened again) tries once more.
    case failed(RealtimeSubscriptionError)
    /// Unsubscribed (or the client was `reset`).
    case closed
}

/// A subscription the server refused: its `subscribe_error`.
public struct RealtimeSubscriptionError: Error, Hashable, Sendable {
    /// As the server names it (`UnauthorizedException`, `SubscriptionProcessingError`, …).
    public let errorType: String
    public let message: String

    public init(errorType: String, message: String) {
        self.errorType = errorType
        self.message = message
    }

    /// The authorizer refused it: the error type names `Unauthorized`.
    public var isUnauthorized: Bool { errorType.localizedCaseInsensitiveContains("unauthorized") }
}

/// One event from a channel: the decoded JSON of one entry of a `data` message.
public struct RealtimeEvent: Sendable {
    /// The channel it came on: `/chat/conversation/42`.
    public let channel: String
    /// The payload's `type`, when it has one: what handlers are registered by.
    public let type: String?
    public let payload: JSONValue

    public init(channel: String, type: String?, payload: JSONValue) {
        self.channel = channel
        self.type = type
        self.payload = payload
    }

    /// The payload as a generated type, read as the client reads answers.
    public func decode<Value: Decodable>(as type: Value.Type = Value.self) throws -> Value {
        try MoldaJSON.decoder().decode(Value.self, from: MoldaJSON.encoder().encode(payload))
    }
}

/// Where the Event API is and how long the client waits.
public struct RealtimeConfiguration: Sendable {
    /// The realtime endpoint: `wss://<id>.appsync-realtime-api.<region>.amazonaws.com/event/realtime`.
    public var url: URL
    /// The HTTP endpoint's host (`<id>.appsync-api.<region>.amazonaws.com`): AppSync reads it in
    /// the authorization of the connection and of each subscription.
    public var host: String
    /// How long a connection may take to be acknowledged.
    public var connectTimeout: Duration
    /// The first wait after a lost connection; each next one doubles, up to `maximumBackoff`.
    public var initialBackoff: Duration
    public var maximumBackoff: Duration

    public init(
        url: URL,
        host: String,
        connectTimeout: Duration = .seconds(10),
        initialBackoff: Duration = .seconds(1),
        maximumBackoff: Duration = .seconds(30)
    ) {
        self.url = url
        self.host = host
        self.connectTimeout = connectTimeout
        self.initialBackoff = initialBackoff
        self.maximumBackoff = maximumBackoff
    }

    /// From the Event API's HTTP endpoint (`https://<id>.appsync-api.<region>.amazonaws.com/event`,
    /// or a custom domain's `https://api.example.com/event`): the realtime URL is the same with
    /// `appsync-realtime-api` and `/event/realtime`.
    public init?(httpEndpoint: URL) {
        guard let host = httpEndpoint.host else { return nil }
        let realtimeHost = host.replacingOccurrences(of: ".appsync-api.", with: ".appsync-realtime-api.")
        guard let url = URL(string: "wss://\(realtimeHost)/event/realtime") else { return nil }
        self.init(url: url, host: host)
    }
}

/// The headers that authorize a connection and each subscription (AppSync adds `host` itself
/// from the configuration), and how to get new ones when the authorizer refuses them.
public struct RealtimeAuthorization: Sendable {
    let headers: @Sendable () async throws -> [String: String]
    let refresh: (@Sendable () async throws -> Void)?

    public init(
        headers: @escaping @Sendable () async throws -> [String: String],
        refresh: (@Sendable () async throws -> Void)? = nil
    ) {
        self.headers = headers
        self.refresh = refresh
    }

    /// `Authorization: <token>` from the app's `BearerTokenProvider`, the one `BearerAuthMiddleware`
    /// reads (Cognito, OIDC or a Lambda authorizer). `scheme` prefixes it (`"Bearer"`); AppSync's
    /// examples send the token alone, the default.
    public static func token(_ provider: some BearerTokenProvider, scheme: String? = nil) -> RealtimeAuthorization {
        RealtimeAuthorization(
            headers: {
                guard let token = await provider.token() else { return [:] }
                return ["Authorization": scheme.map { "\($0) \(token)" } ?? token]
            },
            refresh: { _ = try await provider.refreshToken() }
        )
    }

    /// `x-api-key: <key>`.
    public static func apiKey(_ key: String) -> RealtimeAuthorization {
        RealtimeAuthorization(headers: { ["x-api-key": key] })
    }
}

/// A screen's hold on one channel. Two subscriptions to a channel share one on the server; it is
/// unsubscribed there when the last one goes.
@MainActor
public final class RealtimeSubscription {
    public let channel: String
    private let channelState: RealtimeChannel
    private weak var client: RealtimeClient?
    private var isClosed = false

    init(channel: String, channelState: RealtimeChannel, client: RealtimeClient) {
        self.channel = channel
        self.channelState = channelState
        self.client = client
    }

    /// Where it stands; observed by SwiftUI as the channel's state changes.
    public var state: RealtimeSubscriptionState {
        isClosed ? .closed : channelState.state
    }

    /// Lets go of the channel.
    public func unsubscribe() {
        guard !isClosed else { return }
        isClosed = true
        client?.release(channelState)
    }
}

/// One channel as the client holds it: its id on the current connection and its state.
@MainActor @Observable
final class RealtimeChannel {
    let channel: String
    var state: RealtimeSubscriptionState = .pending
    @ObservationIgnored var holders = 0
    @ObservationIgnored var subscriptionId: String?
    @ObservationIgnored var refreshedAuthorization = false

    init(channel: String) {
        self.channel = channel
    }
}

/// Removes a handler registered with `RealtimeClient.on`.
@MainActor
public final class RealtimeHandler {
    private let remove: @MainActor () -> Void
    private var isCancelled = false

    init(remove: @escaping @MainActor () -> Void) {
        self.remove = remove
    }

    public func cancel() {
        guard !isCancelled else { return }
        isCancelled = true
        remove()
    }
}

/// A realtime connection to an AWS AppSync Events API: one WebSocket, many channels.
///
///     let realtime = RealtimeClient(
///         configuration: RealtimeConfiguration(httpEndpoint: URL(string: "https://abc.appsync-api.us-east-1.amazonaws.com/event")!)!,
///         authorization: .token(session),
///         queryClient: queryClient
///     )
///     realtime.on("message.created") { event in … }            // by the payload's `type`
///     realtime.connect()
///     let room = realtime.subscribe("/chat/conversation/\(id)")  // while the screen is open
///     room.unsubscribe()
///
/// Rules (ARCHITECTURE.md, "Realtime"):
///
/// - The connection offers `aws-appsync-event-ws` and `header-<authorization>` as subprotocols,
///   sends `connection_init` and waits `connectTimeout` for `connection_ack`. Every message from
///   the server (a `ka` every minute) restarts the watch; none within the ack's
///   `connectionTimeoutMs` (5 minutes) closes the connection and opens another.
/// - A lost connection is opened again after a wait that starts at `initialBackoff`, doubles each
///   try up to `maximumBackoff`, and takes a random half to all of it (jitter); the connection
///   coming back skips the wait. A refused upgrade (401, 403) refreshes the authorization first.
/// - Every channel subscribed is subscribed again on each new connection. A `subscribe_error` that
///   names `Unauthorized` refreshes the authorization and tries once more; any other refusal, or
///   a second one, leaves it `failed` until a new `subscribe`.
/// - Each acknowledged connection after the first since `connect()` is a reconnection: the events
///   in between were missed, so `invalidatesOnReconnect` (every key by default) is invalidated in
///   `queryClient`, and `reconnections` (this client is a `Connectivity`) tells the rest.
/// - The app going to the background closes the connection (`disconnected`); its return opens it.
/// - Events arrive on the main actor, to the handlers of their payload's `type` and to those of
///   `everyType`.
///
/// AppSync allows 200 subscriptions per connection by default, an adjustable quota
/// (https://docs.aws.amazon.com/general/latest/gr/appsync.html); the client does not count them.
@MainActor @Observable
public final class RealtimeClient: Connectivity {
    /// What `on` takes to hear every event, whatever its type.
    public nonisolated static let everyType = "*"

    public private(set) var state: RealtimeConnectionState = .disconnected

    @ObservationIgnored public let configuration: RealtimeConfiguration
    @ObservationIgnored private let authorization: RealtimeAuthorization
    @ObservationIgnored private let transport: any RealtimeTransport
    @ObservationIgnored private weak var queryClient: QueryClient?
    @ObservationIgnored private let invalidatesOnReconnect: [QueryKey]
    @ObservationIgnored private let sleep: @Sendable (Duration) async throws -> Void
    @ObservationIgnored private let random: @Sendable () -> Double
    @ObservationIgnored private let reconnectionSignal = ManualConnectivity()

    @ObservationIgnored private var channels: [String: RealtimeChannel] = [:]
    @ObservationIgnored private var handlers: [String: [ObjectIdentifier: (RealtimeHandler, @MainActor (RealtimeEvent) -> Void)]] = [:]
    @ObservationIgnored private var stateContinuations: [UUID: AsyncStream<RealtimeConnectionState>.Continuation] = [:]

    @ObservationIgnored private var isWanted = false
    @ObservationIgnored private var isInBackground = false
    @ObservationIgnored private var hasConnectedSinceStart = false
    @ObservationIgnored private var loopTask: Task<Void, Never>?
    @ObservationIgnored private var connection: (any RealtimeConnection)?
    @ObservationIgnored private var watchdog: Task<Void, Never>?
    @ObservationIgnored private var backoffTask: Task<Void, any Error>?
    @ObservationIgnored private var sendTail: Task<Void, Never>?
    @ObservationIgnored private var keepAliveTimeout: Duration = .milliseconds(300_000)
    @ObservationIgnored private nonisolated(unsafe) var listeners: [Task<Void, Never>] = []

    public init(
        configuration: RealtimeConfiguration,
        authorization: RealtimeAuthorization,
        transport: any RealtimeTransport = URLSessionWebSocketTransport(),
        queryClient: QueryClient? = nil,
        invalidatesOnReconnect: [QueryKey] = [QueryKey([])],
        appLifecycle: (any AppLifecycle)? = QueryClient.systemAppLifecycle,
        connectivity: (any Connectivity)? = QueryClient.systemConnectivity,
        sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) },
        random: @escaping @Sendable () -> Double = { Double.random(in: 0..<1) }
    ) {
        self.configuration = configuration
        self.authorization = authorization
        self.transport = transport
        self.queryClient = queryClient
        self.invalidatesOnReconnect = invalidatesOnReconnect
        self.sleep = sleep
        self.random = random
        if let appLifecycle {
            listen(to: appLifecycle.backgrounds) { $0.enteredBackground() }
            listen(to: appLifecycle.foregrounds) { $0.enteredForeground() }
        }
        if let connectivity {
            listen(to: connectivity.reconnections) { $0.networkCameBack() }
        }
    }

    deinit {
        for listener in listeners { listener.cancel() }
    }

    /// An event for each reconnection (an acknowledged connection after the first since
    /// `connect()`): what a `QueryClient` or an `Outbox` listens to as a `Connectivity`.
    public nonisolated var reconnections: AsyncStream<Void> { reconnectionSignal.reconnections }

    /// Each state from now on, starting with the current one.
    public func states() -> AsyncStream<RealtimeConnectionState> {
        AsyncStream { continuation in
            let id = UUID()
            continuation.yield(state)
            stateContinuations[id] = continuation
            continuation.onTermination = { [weak self] _ in
                Task { @MainActor in self?.stateContinuations.removeValue(forKey: id) }
            }
        }
    }

    // MARK: Connection

    /// Opens the connection and keeps it open (again after each loss) until `disconnect()`.
    public func connect() {
        guard !isWanted else { return }
        isWanted = true
        hasConnectedSinceStart = false
        if !isInBackground { startLoop() }
    }

    /// Closes the connection and stops reopening it. The channels stay held: `connect()`
    /// subscribes them again.
    public func disconnect() {
        isWanted = false
        stopLoop()
    }

    /// `disconnect()`, and every channel let go (each subscription `closed`): on sign-out.
    public func reset() {
        disconnect()
        for channel in channels.values { channel.state = .closed }
        channels = [:]
    }

    // MARK: Channels

    /// Holds `channel` (`/chat/conversation/42`; a missing leading `/` is added) until the
    /// returned subscription's `unsubscribe()`. A channel already held is shared; one the server
    /// refused is tried once more.
    public func subscribe(_ channel: String) -> RealtimeSubscription {
        let name = channel.hasPrefix("/") ? channel : "/" + channel
        let held: RealtimeChannel
        if let existing = channels[name] {
            held = existing
            if case .failed = existing.state {
                existing.state = .pending
                existing.refreshedAuthorization = false
                sendSubscribe(existing)
            }
        } else {
            held = RealtimeChannel(channel: name)
            channels[name] = held
            sendSubscribe(held)
        }
        held.holders += 1
        return RealtimeSubscription(channel: name, channelState: held, client: self)
    }

    /// The channels held now, sorted.
    public var subscribedChannels: [String] { channels.keys.sorted() }

    func release(_ channel: RealtimeChannel) {
        channel.holders -= 1
        guard channel.holders <= 0, channels[channel.channel] === channel else { return }
        channels.removeValue(forKey: channel.channel)
        channel.state = .closed
        if let id = channel.subscriptionId, let connection, state == .connected {
            enqueueSend(RealtimeMessages.unsubscribe(id: id), on: connection)
        }
    }

    // MARK: Handlers

    /// Calls `handler` with every event whose payload's `type` is `type` (`everyType` for all),
    /// until the returned handler is cancelled.
    @discardableResult
    public func on(_ type: String, _ handler: @escaping @MainActor (RealtimeEvent) -> Void) -> RealtimeHandler {
        var registration: RealtimeHandler!
        registration = RealtimeHandler { [weak self] in
            self?.handlers[type]?.removeValue(forKey: ObjectIdentifier(registration))
        }
        handlers[type, default: [:]][ObjectIdentifier(registration)] = (registration, handler)
        return registration
    }

    // MARK: Lifecycle

    private func enteredBackground() {
        isInBackground = true
        guard isWanted else { return }
        stopLoop()
    }

    private func enteredForeground() {
        guard isInBackground else { return }
        isInBackground = false
        if isWanted, loopTask == nil { startLoop() }
    }

    private func networkCameBack() {
        backoffTask?.cancel()
    }

    private func listen(to events: AsyncStream<Void>, _ action: @escaping @MainActor (RealtimeClient) -> Void) {
        listeners.append(Task { [weak self] in
            for await _ in events {
                guard let self else { return }
                action(self)
            }
        })
    }

    // MARK: Loop

    private func startLoop() {
        guard loopTask == nil else { return }
        loopTask = Task { [weak self] in await self?.run() }
    }

    private func stopLoop() {
        loopTask?.cancel()
        loopTask = nil
        backoffTask?.cancel()
        watchdog?.cancel()
        watchdog = nil
        connection?.close()
        connection = nil
        for channel in channels.values where channel.state == .active {
            channel.state = .pending
        }
        setState(.disconnected)
    }

    private func run() async {
        var failures = 0
        var refreshFirst = false
        while !Task.isCancelled {
            setState(hasConnectedSinceStart ? .reconnecting : .connecting)
            if refreshFirst {
                refreshFirst = false
                try? await authorization.refresh?()
            }
            var opened: (any RealtimeConnection)?
            do {
                let connection = try await open()
                opened = connection
                guard !Task.isCancelled else {
                    connection.close()
                    return
                }
                failures = 0
                let isReconnection = hasConnectedSinceStart
                hasConnectedSinceStart = true
                self.connection = connection
                setState(.connected)
                for channel in channels.values where !isFailed(channel) {
                    channel.state = .pending
                    channel.refreshedAuthorization = false
                    sendSubscribe(channel)
                }
                if isReconnection { reconnected() }
                try await read(connection)
            } catch RealtimeTransportError.handshakeRejected {
                refreshFirst = true
            } catch RealtimeConnectionError.refused(let unauthorized) {
                refreshFirst = unauthorized
            } catch {
                // Lost: opened again below.
            }
            opened?.close()
            // A disconnect() while this ran already cleaned up, and a new loop may own the state.
            guard !Task.isCancelled else { return }
            watchdog?.cancel()
            watchdog = nil
            connection = nil
            for channel in channels.values where channel.state == .active {
                channel.state = .pending
            }
            failures += 1
            setState(.reconnecting)
            await waitBeforeRetry(failures: failures)
        }
    }

    /// Opens a connection and waits for its acknowledgement.
    private func open() async throws -> any RealtimeConnection {
        let headers = try await authorizationHeaders()
        let connection = try await transport.connect(
            url: configuration.url,
            protocols: [RealtimeMessages.subprotocol, RealtimeMessages.authorizationSubprotocol(headers)]
        )
        arm(connection, timeout: configuration.connectTimeout)
        do {
            try await connection.send(RealtimeMessages.connectionInit())
            while true {
                let text = try await connection.receive()
                guard let message = RealtimeMessages.Incoming(text) else { continue }
                switch message.type {
                case "connection_ack":
                    keepAliveTimeout = .milliseconds(message.connectionTimeoutMs ?? 300_000)
                    arm(connection, timeout: keepAliveTimeout)
                    return connection
                case "connection_error", "error":
                    throw RealtimeConnectionError.refused(unauthorized: message.errors.contains {
                        $0.errorType.localizedCaseInsensitiveContains("unauthorized")
                    })
                default:
                    continue
                }
            }
        } catch {
            connection.close()
            throw error
        }
    }

    /// Reads until the connection is lost, restarting the keep-alive watch on every message.
    private func read(_ connection: any RealtimeConnection) async throws {
        while !Task.isCancelled {
            let text = try await connection.receive()
            guard !Task.isCancelled else { return }
            arm(connection, timeout: keepAliveTimeout)
            guard let message = RealtimeMessages.Incoming(text) else { continue }
            switch message.type {
            case "subscribe_success":
                if let channel = channel(withId: message.id) { channel.state = .active }
            case "subscribe_error":
                guard let channel = channel(withId: message.id) else { continue }
                let first = message.errors.first
                let error = RealtimeSubscriptionError(errorType: first?.errorType ?? "", message: first?.message ?? "")
                if error.isUnauthorized, !channel.refreshedAuthorization, let refresh = authorization.refresh {
                    channel.refreshedAuthorization = true
                    channel.subscriptionId = nil
                    try? await refresh()
                    if channels[channel.channel] === channel { sendSubscribe(channel) }
                } else {
                    channel.subscriptionId = nil
                    channel.state = .failed(error)
                }
            case "data":
                guard let channel = channel(withId: message.id) else { continue }
                for payload in message.events {
                    deliver(RealtimeEvent(channel: channel.channel, type: payload.objectValue?["type"]?.stringValue, payload: payload))
                }
            case "connection_error":
                return
            default:
                // `ka` restarted the watch above; `unsubscribe_success`, `unsubscribe_error` and
                // `broadcast_error` need nothing.
                continue
            }
        }
    }

    /// Closes `connection` when nothing comes within `timeout`.
    private func arm(_ connection: any RealtimeConnection, timeout: Duration) {
        watchdog?.cancel()
        let sleep = sleep
        watchdog = Task {
            do { try await sleep(timeout) } catch { return }
            guard !Task.isCancelled else { return }
            connection.close()
        }
    }

    private func waitBeforeRetry(failures: Int) async {
        let wait = Self.backoff(
            failures: failures,
            initial: configuration.initialBackoff,
            maximum: configuration.maximumBackoff,
            random: random()
        )
        let sleep = sleep
        let task = Task { try await sleep(wait) }
        backoffTask = task
        _ = try? await task.value
        backoffTask = nil
    }

    /// The wait after the `failures`-th failed try in a row: `initial` doubled per failure after
    /// the first, at most `maximum`, times a random half to all of it (`random` in 0…1).
    nonisolated static func backoff(failures: Int, initial: Duration, maximum: Duration, random: Double) -> Duration {
        var base = initial
        var doublings = max(failures, 1) - 1
        while doublings > 0, base < maximum {
            base = base * 2
            doublings -= 1
        }
        return min(base, maximum) * (0.5 + 0.5 * random)
    }

    private func reconnected() {
        if let queryClient {
            for prefix in invalidatesOnReconnect { queryClient.invalidate(prefix) }
        }
        reconnectionSignal.reconnected()
    }

    // MARK: Sending

    private func sendSubscribe(_ channel: RealtimeChannel) {
        guard let connection, state == .connected else { return }
        let id = UUID().uuidString.lowercased()
        channel.subscriptionId = id
        let name = channel.channel
        let authorization = authorization
        let host = configuration.host
        enqueueSend(on: connection) {
            var headers = (try? await authorization.headers()) ?? [:]
            headers["host"] = host
            return RealtimeMessages.subscribe(id: id, channel: name, authorization: headers)
        }
    }

    private func enqueueSend(_ text: String, on connection: any RealtimeConnection) {
        enqueueSend(on: connection) { text }
    }

    /// Sends in the order asked, each after the one before.
    private func enqueueSend(on connection: any RealtimeConnection, _ text: @escaping @Sendable () async -> String) {
        let previous = sendTail
        sendTail = Task {
            await previous?.value
            try? await connection.send(await text())
        }
    }

    private func authorizationHeaders() async throws -> [String: String] {
        var headers = try await authorization.headers()
        headers["host"] = configuration.host
        return headers
    }

    // MARK: Private

    private func channel(withId id: String?) -> RealtimeChannel? {
        guard let id else { return nil }
        return channels.values.first { $0.subscriptionId == id }
    }

    private func isFailed(_ channel: RealtimeChannel) -> Bool {
        if case .failed = channel.state { return true }
        return false
    }

    private func deliver(_ event: RealtimeEvent) {
        var targets: [@MainActor (RealtimeEvent) -> Void] = []
        if let type = event.type { targets += (handlers[type] ?? [:]).values.map(\.1) }
        targets += (handlers[Self.everyType] ?? [:]).values.map(\.1)
        for handler in targets { handler(event) }
    }

    private func setState(_ newState: RealtimeConnectionState) {
        guard state != newState else { return }
        state = newState
        for continuation in stateContinuations.values { continuation.yield(newState) }
    }
}

/// The server refused the connection before acknowledging it.
enum RealtimeConnectionError: Error {
    case refused(unauthorized: Bool)
}
