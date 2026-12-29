import Foundation
@testable import MoldaQuery
@testable import MoldaRealtime
import MoldaRuntime
import Testing

private let configuration = RealtimeConfiguration(
    url: URL(string: "wss://example.appsync-realtime-api.us-east-1.amazonaws.com/event/realtime")!,
    host: "example.appsync-api.us-east-1.amazonaws.com"
)

/// A token provider whose refresh the test counts.
private actor Tokens: BearerTokenProvider {
    private(set) var current = "token-1"
    private(set) var refreshes = 0

    func token() async -> String? { current }

    func refreshToken() async throws -> String? {
        refreshes += 1
        current = "token-\(refreshes + 1)"
        return current
    }
}

@MainActor
private struct Harness {
    let clock = TestClock()
    let transport = ManualRealtimeTransport()
    let lifecycle = ManualAppLifecycle()
    let connectivity = ManualConnectivity()
    let tokens = Tokens()
    let client: RealtimeClient

    init(random: Double = 0, queryClient: QueryClient? = nil) {
        let clock = clock
        client = RealtimeClient(
            configuration: configuration,
            authorization: .token(tokens),
            transport: transport,
            queryClient: queryClient,
            appLifecycle: lifecycle,
            connectivity: connectivity,
            sleep: { try await clock.sleep($0) },
            random: { random }
        )
    }

    var connection: ManualRealtimeConnection { transport.connections.last! }

    /// The frames the current connection carried, as JSON.
    func frames(_ connection: ManualRealtimeConnection? = nil) -> [JSONValue] {
        (connection ?? self.connection).sent.map { try! JSONDecoder().decode(JSONValue.self, from: Data($0.utf8)) }
    }

    func subscribeFrames(_ connection: ManualRealtimeConnection? = nil) -> [JSONValue] {
        frames(connection).filter { $0.objectValue?["type"] == .string("subscribe") }
    }

    /// Connects and acknowledges.
    func connected() async {
        client.connect()
        await settle()
        connection.acknowledge()
        await settle()
    }

    /// The server confirms every subscribe the current connection sent.
    func confirmSubscriptions() async {
        for frame in subscribeFrames() {
            let id = frame.objectValue!["id"]!.stringValue!
            connection.deliver(#"{"type":"subscribe_success","id":"\#(id)"}"#)
        }
        await settle()
    }
}

@MainActor
struct RealtimeConformanceTests {
    @Test func theAuthorizationTravelsAsABase64URLSubprotocol() throws {
        for testCase in try conformance("realtime.json").objectValue!["subprotocols"]!.arrayValue! {
            let object = testCase.objectValue!
            let headers = object["headers"]!.objectValue!.mapValues { $0.stringValue! }
            let expected = object["protocols"]!.arrayValue!.map { $0.stringValue! }
            #expect(
                [RealtimeMessages.subprotocol, RealtimeMessages.authorizationSubprotocol(headers)] == expected,
                "\(object["name"]!.stringValue!)"
            )
        }
    }

    @Test func framesAreWrittenAsTheGuideShowsThem() throws {
        for testCase in try conformance("realtime.json").objectValue!["frames"]!.arrayValue! {
            let object = testCase.objectValue!
            let text: String
            switch object["kind"]!.stringValue! {
            case "connection_init":
                text = RealtimeMessages.connectionInit()
            case "subscribe":
                text = RealtimeMessages.subscribe(
                    id: object["id"]!.stringValue!,
                    channel: object["channel"]!.stringValue!,
                    authorization: object["authorization"]!.objectValue!.mapValues { $0.stringValue! }
                )
            default:
                text = RealtimeMessages.unsubscribe(id: object["id"]!.stringValue!)
            }
            #expect(try JSONDecoder().decode(JSONValue.self, from: Data(text.utf8)) == object["frame"]!, "\(object["name"]!.stringValue!)")
        }
    }

    @Test func eachEntryOfADataMessageIsAnEvent() throws {
        for testCase in try conformance("realtime.json").objectValue!["events"]!.arrayValue! {
            let object = testCase.objectValue!
            let message = try #require(RealtimeMessages.Incoming(object["message"]!.stringValue!))
            let expected = object["events"]!.arrayValue!
            #expect(message.events == expected.map { $0.objectValue!["payload"]! }, "\(object["name"]!.stringValue!)")
            #expect(
                message.events.map { $0.objectValue?["type"]?.stringValue } == expected.map { $0.objectValue!["type"]!.stringValue },
                "\(object["name"]!.stringValue!)"
            )
        }
    }

    @Test func theBackoffDoublesUpToItsMaximumWithJitter() throws {
        let backoff = try conformance("realtime.json").objectValue!["backoff"]!.objectValue!
        let initial = Duration.milliseconds(backoff["initialMilliseconds"]!.integerValue!)
        let maximum = Duration.milliseconds(backoff["maximumMilliseconds"]!.integerValue!)
        for testCase in backoff["cases"]!.arrayValue! {
            let object = testCase.objectValue!
            let wait = RealtimeClient.backoff(
                failures: object["failures"]!.integerValue!,
                initial: initial,
                maximum: maximum,
                random: object["random"]!.doubleValue!
            )
            #expect(wait == .milliseconds(object["milliseconds"]!.integerValue!), "\(object)")
        }
    }
}

@MainActor
struct RealtimeClientTests {
    @Test func connectsWithTheSubprotocolsAndIsConnectedOnTheAck() async throws {
        let harness = Harness()
        var states: [RealtimeConnectionState] = []
        let watching = Task { for await state in harness.client.states() { states.append(state) } }

        harness.client.connect()
        await settle()
        #expect(harness.client.state == .connecting)
        let connection = harness.connection
        #expect(connection.url == configuration.url)
        #expect(connection.protocols == [
            "aws-appsync-event-ws",
            RealtimeMessages.authorizationSubprotocol(["Authorization": "token-1", "host": configuration.host]),
        ])
        #expect(harness.frames() == [.object(["type": .string("connection_init")])])

        connection.acknowledge()
        await settle()
        #expect(harness.client.state == .connected)
        #expect(states == [.disconnected, .connecting, .connected])
        watching.cancel()
    }

    @Test func aChannelHeldBeforeTheConnectionIsSubscribedOnTheAckAndItsEventsReachTheirHandlers() async throws {
        let harness = Harness()
        let room = harness.client.subscribe("chat/conversation/42")
        #expect(room.channel == "/chat/conversation/42")
        #expect(room.state == .pending)
        var created: [RealtimeEvent] = []
        var every = 0
        harness.client.on("message.created") { created.append($0) }
        let counting = harness.client.on(RealtimeClient.everyType) { _ in every += 1 }

        await harness.connected()
        let subscribe = try #require(harness.subscribeFrames().first?.objectValue)
        #expect(subscribe["channel"] == .string("/chat/conversation/42"))
        #expect(subscribe["authorization"] == .object(["Authorization": .string("token-1"), "host": .string(configuration.host)]))
        await harness.confirmSubscriptions()
        #expect(room.state == .active)

        let id = subscribe["id"]!.stringValue!
        harness.connection.deliver(#"{"type":"data","id":"\#(id)","event":["{\"type\":\"message.created\",\"message_id\":\"m-1\"}","{\"type\":\"typing\"}"]}"#)
        await settle()
        #expect(created.map(\.channel) == ["/chat/conversation/42"])
        #expect(created.first?.payload.objectValue?["message_id"] == .string("m-1"))
        struct Created: Decodable { let messageId: String; enum CodingKeys: String, CodingKey { case messageId = "message_id" } }
        #expect(try created.first?.decode(as: Created.self).messageId == "m-1")
        #expect(every == 2)

        counting.cancel()
        harness.connection.deliver(#"{"type":"data","id":"\#(id)","event":["{\"type\":\"typing\"}"]}"#)
        await settle()
        #expect(every == 2)
    }

    @Test func twoHoldersShareAChannelAndTheLastOneUnsubscribesIt() async throws {
        let harness = Harness()
        await harness.connected()
        let first = harness.client.subscribe("/user/u-1")
        let second = harness.client.subscribe("/user/u-1")
        await settle()
        #expect(harness.subscribeFrames().count == 1)
        await harness.confirmSubscriptions()
        let id = harness.subscribeFrames()[0].objectValue!["id"]!

        first.unsubscribe()
        await settle()
        #expect(first.state == .closed)
        #expect(second.state == .active)
        #expect(!harness.frames().contains { $0.objectValue?["type"] == .string("unsubscribe") })

        second.unsubscribe()
        await settle()
        #expect(harness.frames().last == .object(["type": .string("unsubscribe"), "id": id]))
        #expect(harness.client.subscribedChannels.isEmpty)
    }

    @Test func aRefusedSubscriptionFailsWithTheServersErrorAndIsNotTriedAgainOnItsOwn() async throws {
        let harness = Harness()
        await harness.connected()
        let room = harness.client.subscribe("/chat/conversation/7")
        await settle()
        let id = harness.subscribeFrames()[0].objectValue!["id"]!.stringValue!
        harness.connection.deliver(#"{"type":"subscribe_error","id":"\#(id)","errors":[{"errorType":"SubscriptionProcessingError","message":"There was an error processing the operation"}]}"#)
        await settle()
        #expect(room.state == .failed(RealtimeSubscriptionError(errorType: "SubscriptionProcessingError", message: "There was an error processing the operation")))
        #expect(harness.subscribeFrames().count == 1)

        // A new subscribe (the screen opened again) tries once more.
        let again = harness.client.subscribe("/chat/conversation/7")
        await settle()
        #expect(harness.subscribeFrames().count == 2)
        #expect(again.state == .pending)
    }

    @Test func anUnauthorizedSubscriptionRefreshesTheTokenAndTriesOnceMore() async throws {
        let harness = Harness()
        await harness.connected()
        let room = harness.client.subscribe("/chat/conversation/9")
        await settle()
        let refusal = #"{"errorType":"UnauthorizedException","message":"Permission denied"}"#
        harness.connection.deliver(#"{"type":"subscribe_error","id":"\#(harness.subscribeFrames()[0].objectValue!["id"]!.stringValue!)","errors":[\#(refusal)]}"#)
        await settle()
        #expect(await harness.tokens.refreshes == 1)
        let retried = try #require(harness.subscribeFrames().last?.objectValue)
        #expect(harness.subscribeFrames().count == 2)
        #expect(retried["authorization"]?.objectValue?["Authorization"] == .string("token-2"))
        #expect(room.state == .pending)

        harness.connection.deliver(#"{"type":"subscribe_error","id":"\#(retried["id"]!.stringValue!)","errors":[\#(refusal)]}"#)
        await settle()
        #expect(await harness.tokens.refreshes == 1)
        #expect(harness.subscribeFrames().count == 2)
        guard case .failed(let error) = room.state else {
            Issue.record("expected a failure, got \(room.state)")
            return
        }
        #expect(error.isUnauthorized)
    }

    @Test func aLostConnectionIsOpenedAgainAfterTheBackoffResubscribedAndInvalidatesTheCache() async throws {
        let clock = TestClock()
        let queryClient = QueryClient(appLifecycle: nil, connectivity: nil, now: { clock.now }, sleep: { try await clock.sleep($0) })
        var fetches = 0
        let read = queryClient.query(QueryRequest(key: QueryKey("message", "listMessages")) { () async throws -> Int in
            fetches += 1
            return fetches
        })
        let observing = Task { await read.observe() }
        await settle()
        #expect(fetches == 1)

        let harness = Harness(random: 0, queryClient: queryClient)
        var reconnections = 0
        let listening = Task { for await _ in harness.client.reconnections { reconnections += 1 } }
        let room = harness.client.subscribe("/chat/conversation/1")
        let user = harness.client.subscribe("/user/u-1")
        await harness.connected()
        await harness.confirmSubscriptions()
        #expect(fetches == 1)
        let first = harness.connection

        first.drop()
        await settle()
        #expect(harness.client.state == .reconnecting)
        #expect(room.state == .pending)
        #expect(harness.transport.connections.count == 1)

        // First failure: 1 s halved by a random 0.
        await harness.clock.advance(by: .milliseconds(499))
        #expect(harness.transport.connections.count == 1)
        await harness.clock.advance(by: .milliseconds(1))
        #expect(harness.transport.connections.count == 2)
        #expect(harness.client.state == .reconnecting)

        harness.connection.acknowledge()
        await settle()
        #expect(harness.client.state == .connected)
        #expect(Set(harness.subscribeFrames().map { $0.objectValue!["channel"]! }) == [.string("/chat/conversation/1"), .string("/user/u-1")])
        await harness.confirmSubscriptions()
        #expect(room.state == .active)
        #expect(user.state == .active)
        #expect(reconnections == 1)
        #expect(fetches == 2)
        observing.cancel()
        listening.cancel()
    }

    @Test func failuresInARowWaitLongerAndTheNetworkComingBackSkipsTheWait() async throws {
        let harness = Harness(random: 1)
        harness.transport.failNextConnect()
        harness.transport.failNextConnect()
        harness.client.connect()
        await settle()
        #expect(harness.transport.connections.isEmpty)
        await harness.clock.advance(by: .seconds(1))
        #expect(harness.transport.connections.isEmpty)
        // Second failure: 2 s.
        await harness.clock.advance(by: .milliseconds(1999))
        #expect(harness.transport.connections.isEmpty)
        harness.connectivity.reconnected()
        await settle()
        #expect(harness.transport.connections.count == 1)
        #expect(harness.client.state == .connecting)
    }

    @Test func noMessageWithinTheConnectionTimeoutOpensAnotherConnection() async throws {
        let harness = Harness()
        harness.client.connect()
        await settle()
        harness.connection.acknowledge(connectionTimeoutMs: 1000)
        await settle()
        await harness.clock.advance(by: .milliseconds(900))
        harness.connection.deliver(#"{"type":"ka"}"#)
        await settle()
        await harness.clock.advance(by: .milliseconds(900))
        #expect(harness.transport.connections.count == 1)
        #expect(!harness.transport.connections[0].isClosed)
        await harness.clock.advance(by: .milliseconds(100))
        #expect(harness.transport.connections[0].isClosed)
        #expect(harness.client.state == .reconnecting)
    }

    @Test func noAckWithinTheConnectTimeoutIsAFailure() async throws {
        let harness = Harness()
        harness.client.connect()
        await settle()
        await harness.clock.advance(by: .seconds(10))
        #expect(harness.transport.connections[0].isClosed)
        #expect(harness.client.state == .connecting || harness.client.state == .reconnecting)
    }

    @Test func theBackgroundClosesTheConnectionAndTheForegroundOpensItAsAReconnection() async throws {
        let harness = Harness()
        var reconnections = 0
        let listening = Task { for await _ in harness.client.reconnections { reconnections += 1 } }
        let room = harness.client.subscribe("/user/u-1")
        await harness.connected()
        await harness.confirmSubscriptions()

        harness.lifecycle.enteredBackground()
        await settle()
        #expect(harness.client.state == .disconnected)
        #expect(harness.transport.connections[0].isClosed)
        #expect(room.state == .pending)

        harness.lifecycle.enteredForeground()
        await settle()
        #expect(harness.client.state == .reconnecting)
        harness.connection.acknowledge()
        await settle()
        #expect(harness.client.state == .connected)
        #expect(harness.subscribeFrames().count == 1)
        #expect(reconnections == 1)
        listening.cancel()
    }

    @Test func aRefusedUpgradeRefreshesTheAuthorizationBeforeTheNextTry() async throws {
        let harness = Harness()
        harness.transport.failNextConnect(with: RealtimeTransportError.handshakeRejected(status: 401))
        harness.client.connect()
        await settle()
        await harness.clock.advance(by: .milliseconds(500))
        #expect(await harness.tokens.refreshes == 1)
        #expect(harness.connection.protocols[1] == RealtimeMessages.authorizationSubprotocol(["Authorization": "token-2", "host": configuration.host]))
    }

    @Test func disconnectStopsAndResetLetsEveryChannelGo() async throws {
        let harness = Harness()
        let room = harness.client.subscribe("/user/u-1")
        await harness.connected()
        harness.client.disconnect()
        await settle()
        #expect(harness.client.state == .disconnected)
        #expect(harness.connection.isClosed)
        await harness.clock.advance(by: .seconds(60))
        #expect(harness.transport.connections.count == 1)
        #expect(room.state == .pending)

        harness.client.reset()
        #expect(room.state == .closed)
        #expect(harness.client.subscribedChannels.isEmpty)
    }

    @Test func theConfigurationReadsTheRealtimeEndpointFromTheHTTPOne() throws {
        let derived = try #require(RealtimeConfiguration(httpEndpoint: URL(string: "https://abc.appsync-api.us-east-1.amazonaws.com/event")!))
        #expect(derived.url.absoluteString == "wss://abc.appsync-realtime-api.us-east-1.amazonaws.com/event/realtime")
        #expect(derived.host == "abc.appsync-api.us-east-1.amazonaws.com")
        let custom = try #require(RealtimeConfiguration(httpEndpoint: URL(string: "https://api.example.com/event")!))
        #expect(custom.url.absoluteString == "wss://api.example.com/event/realtime")
    }
}
