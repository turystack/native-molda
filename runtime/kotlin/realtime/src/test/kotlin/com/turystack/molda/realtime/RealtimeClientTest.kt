package com.turystack.molda.realtime

import com.turystack.molda.query.ManualAppLifecycle
import com.turystack.molda.query.ManualConnectivity
import com.turystack.molda.query.QueryClient
import com.turystack.molda.query.QueryKey
import com.turystack.molda.query.QueryRequest
import com.turystack.molda.runtime.BearerTokenProvider
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerialName
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.double
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds

private val configuration = RealtimeConfiguration(
    url = "wss://example.appsync-realtime-api.us-east-1.amazonaws.com/event/realtime",
    host = "example.appsync-api.us-east-1.amazonaws.com",
)

/** A token provider whose refresh the test counts. */
private class Tokens : BearerTokenProvider {
    var current = "token-1"
    var refreshes = 0

    override suspend fun token(): String = current

    override suspend fun refreshToken(): String {
        refreshes += 1
        current = "token-${refreshes + 1}"
        return current
    }
}

private class Harness(scope: TestScope, random: Double = 0.0, queryClient: QueryClient? = null) {
    val transport = ManualRealtimeTransport()
    val lifecycle = ManualAppLifecycle()
    val connectivity = ManualConnectivity()
    val tokens = Tokens()
    val client = RealtimeClient(
        scope.backgroundScope,
        configuration,
        RealtimeAuthorization.token(tokens),
        transport,
        queryClient = queryClient,
        appLifecycle = lifecycle,
        connectivity = connectivity,
        random = { random },
    )

    val connection: ManualRealtimeConnection get() = transport.connections.last()

    fun frames(connection: ManualRealtimeConnection = this.connection): List<JsonObject> =
        connection.sent.map { Json.parseToJsonElement(it).jsonObject }

    fun subscribeFrames(connection: ManualRealtimeConnection = this.connection): List<JsonObject> =
        frames(connection).filter { it["type"] == JsonPrimitive("subscribe") }

    fun idOf(frame: JsonObject): String = frame["id"]!!.jsonPrimitive.content

    @OptIn(ExperimentalCoroutinesApi::class)
    fun TestScope.connected() {
        client.connect()
        runCurrent()
        connection.acknowledge()
        runCurrent()
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    fun TestScope.confirmSubscriptions() {
        for (frame in subscribeFrames()) connection.deliver("""{"type":"subscribe_success","id":"${idOf(frame)}"}""")
        runCurrent()
    }
}

class RealtimeConformanceTest {
    // `molda/conformance`, three levels above this Gradle project, runtime/kotlin/realtime.
    private val cases = Json.parseToJsonElement(File("../../../conformance/realtime.json").readText()).jsonObject

    @Test
    fun theAuthorizationTravelsAsABase64UrlSubprotocol() {
        for (case in cases["subprotocols"]!!.jsonArray) {
            val fields = case.jsonObject
            val headers = fields["headers"]!!.jsonObject.mapValues { it.value.jsonPrimitive.content }
            assertEquals(
                fields["protocols"]!!.jsonArray.map { it.jsonPrimitive.content },
                listOf(RealtimeMessages.SUBPROTOCOL, RealtimeMessages.authorizationSubprotocol(headers)),
                fields["name"].toString(),
            )
        }
    }

    @Test
    fun framesAreWrittenAsTheGuideShowsThem() {
        for (case in cases["frames"]!!.jsonArray) {
            val fields = case.jsonObject
            val text = when (fields["kind"]!!.jsonPrimitive.content) {
                "connection_init" -> RealtimeMessages.connectionInit()
                "subscribe" -> RealtimeMessages.subscribe(
                    fields["id"]!!.jsonPrimitive.content,
                    fields["channel"]!!.jsonPrimitive.content,
                    fields["authorization"]!!.jsonObject.mapValues { it.value.jsonPrimitive.content },
                )
                else -> RealtimeMessages.unsubscribe(fields["id"]!!.jsonPrimitive.content)
            }
            assertEquals(fields["frame"], Json.parseToJsonElement(text), fields["name"].toString())
        }
    }

    @Test
    fun eachEntryOfADataMessageIsAnEvent() {
        for (case in cases["events"]!!.jsonArray) {
            val fields = case.jsonObject
            val message = RealtimeMessages.Incoming.parse(fields["message"]!!.jsonPrimitive.content)!!
            val expected = fields["events"]!!.jsonArray.map { it.jsonObject }
            assertEquals(expected.map { it["payload"] }, message.events, fields["name"].toString())
            assertEquals(
                expected.map { (it["type"] as? JsonPrimitive)?.takeUnless { type -> type is JsonNull }?.content },
                message.events.map(RealtimeMessages::typeOf),
                fields["name"].toString(),
            )
        }
    }

    @Test
    fun theBackoffDoublesUpToItsMaximumWithJitter() {
        val backoff = cases["backoff"]!!.jsonObject
        val initial = backoff["initialMilliseconds"]!!.jsonPrimitive.int.milliseconds
        val maximum = backoff["maximumMilliseconds"]!!.jsonPrimitive.int.milliseconds
        for (case in backoff["cases"]!!.jsonArray) {
            val fields = case.jsonObject
            assertEquals(
                fields["milliseconds"]!!.jsonPrimitive.int.milliseconds,
                RealtimeClient.backoff(fields["failures"]!!.jsonPrimitive.int, initial, maximum, fields["random"]!!.jsonPrimitive.double),
                case.toString(),
            )
        }
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class RealtimeClientTest {
    @Test
    fun connectsWithTheSubprotocolsAndIsConnectedOnTheAck() = runTest {
        val harness = Harness(this)
        val states = ArrayList<RealtimeConnectionState>()
        backgroundScope.launch { harness.client.state.collect { states.add(it) } }
        runCurrent()
        harness.client.connect()
        runCurrent()
        assertEquals(RealtimeConnectionState.Connecting, harness.client.state.value)
        val connection = harness.connection
        assertEquals(configuration.url, connection.url)
        assertEquals(
            listOf("aws-appsync-event-ws", RealtimeMessages.authorizationSubprotocol(mapOf("Authorization" to "token-1", "host" to configuration.host))),
            connection.protocols,
        )
        assertEquals(listOf(JsonObject(mapOf("type" to JsonPrimitive("connection_init")))), harness.frames())

        connection.acknowledge()
        runCurrent()
        assertEquals(RealtimeConnectionState.Connected, harness.client.state.value)
        assertEquals(listOf(RealtimeConnectionState.Disconnected, RealtimeConnectionState.Connecting, RealtimeConnectionState.Connected), states)
    }

    @Serializable
    private data class Created(@SerialName("message_id") val messageId: String)

    @Test
    fun aChannelHeldBeforeTheConnectionIsSubscribedOnTheAckAndItsEventsReachTheirHandlers() = runTest {
        val harness = Harness(this)
        val room = harness.client.subscribe("chat/conversation/42")
        assertEquals("/chat/conversation/42", room.channel)
        assertEquals(RealtimeSubscriptionState.Pending, room.state.value)
        val created = ArrayList<RealtimeEvent>()
        var every = 0
        harness.client.on("message.created") { created.add(it) }
        val counting = harness.client.on(RealtimeClient.EVERY_TYPE) { every += 1 }

        with(harness) { connected() }
        val subscribe = harness.subscribeFrames().first()
        assertEquals(JsonPrimitive("/chat/conversation/42"), subscribe["channel"])
        assertEquals(
            JsonObject(mapOf("Authorization" to JsonPrimitive("token-1"), "host" to JsonPrimitive(configuration.host))),
            subscribe["authorization"],
        )
        with(harness) { confirmSubscriptions() }
        assertEquals(RealtimeSubscriptionState.Active, room.state.value)

        val id = harness.idOf(subscribe)
        harness.connection.deliver(
            """{"type":"data","id":"$id","event":["{\"type\":\"message.created\",\"message_id\":\"m-1\"}","{\"type\":\"typing\"}"]}""",
        )
        runCurrent()
        assertEquals(listOf("/chat/conversation/42"), created.map { it.channel })
        assertEquals("m-1", created.first().decode(Created.serializer()).messageId)
        assertEquals(2, every)

        counting.cancel()
        harness.connection.deliver("""{"type":"data","id":"$id","event":["{\"type\":\"typing\"}"]}""")
        runCurrent()
        assertEquals(2, every)
    }

    @Test
    fun twoHoldersShareAChannelAndTheLastOneUnsubscribesIt() = runTest {
        val harness = Harness(this)
        with(harness) { connected() }
        val first = harness.client.subscribe("/user/u-1")
        val second = harness.client.subscribe("/user/u-1")
        runCurrent()
        assertEquals(1, harness.subscribeFrames().size)
        with(harness) { confirmSubscriptions() }
        val id = harness.subscribeFrames()[0]["id"]!!

        first.unsubscribe()
        runCurrent()
        assertEquals(RealtimeSubscriptionState.Closed, first.state.value)
        assertEquals(RealtimeSubscriptionState.Active, second.state.value)
        assertFalse(harness.frames().any { it["type"] == JsonPrimitive("unsubscribe") })

        second.unsubscribe()
        runCurrent()
        assertEquals(JsonObject(mapOf("type" to JsonPrimitive("unsubscribe"), "id" to id)), harness.frames().last())
        assertTrue(harness.client.subscribedChannels.isEmpty())
    }

    @Test
    fun aRefusedSubscriptionFailsWithTheServersErrorAndIsNotTriedAgainOnItsOwn() = runTest {
        val harness = Harness(this)
        with(harness) { connected() }
        val room = harness.client.subscribe("/chat/conversation/7")
        runCurrent()
        val id = harness.idOf(harness.subscribeFrames()[0])
        harness.connection.deliver(
            """{"type":"subscribe_error","id":"$id","errors":[{"errorType":"SubscriptionProcessingError","message":"There was an error processing the operation"}]}""",
        )
        runCurrent()
        assertEquals(
            RealtimeSubscriptionState.Failed(RealtimeSubscriptionError("SubscriptionProcessingError", "There was an error processing the operation")),
            room.state.value,
        )
        assertEquals(1, harness.subscribeFrames().size)

        val again = harness.client.subscribe("/chat/conversation/7")
        runCurrent()
        assertEquals(2, harness.subscribeFrames().size)
        assertEquals(RealtimeSubscriptionState.Pending, again.state.value)
    }

    @Test
    fun anUnauthorizedSubscriptionRefreshesTheTokenAndTriesOnceMore() = runTest {
        val harness = Harness(this)
        with(harness) { connected() }
        val room = harness.client.subscribe("/chat/conversation/9")
        runCurrent()
        val refusal = """{"errorType":"UnauthorizedException","message":"Permission denied"}"""
        harness.connection.deliver("""{"type":"subscribe_error","id":"${harness.idOf(harness.subscribeFrames()[0])}","errors":[$refusal]}""")
        runCurrent()
        assertEquals(1, harness.tokens.refreshes)
        val retried = harness.subscribeFrames().last()
        assertEquals(2, harness.subscribeFrames().size)
        assertEquals(JsonPrimitive("token-2"), retried["authorization"]!!.jsonObject["Authorization"])
        assertEquals(RealtimeSubscriptionState.Pending, room.state.value)

        harness.connection.deliver("""{"type":"subscribe_error","id":"${harness.idOf(retried)}","errors":[$refusal]}""")
        runCurrent()
        assertEquals(1, harness.tokens.refreshes)
        assertEquals(2, harness.subscribeFrames().size)
        assertTrue(assertIs<RealtimeSubscriptionState.Failed>(room.state.value).error.isUnauthorized)
    }

    @Test
    fun aLostConnectionIsOpenedAgainAfterTheBackoffResubscribedAndInvalidatesTheCache() = runTest {
        val queryClient = QueryClient(backgroundScope)
        var fetches = 0
        val read = queryClient.query(QueryRequest(QueryKey("message", "listMessages")) { ++fetches })
        backgroundScope.launch { read.state.collect { } }
        runCurrent()
        assertEquals(1, fetches)

        val harness = Harness(this, random = 0.0, queryClient = queryClient)
        var reconnections = 0
        backgroundScope.launch { harness.client.reconnections.collect { reconnections += 1 } }
        val room = harness.client.subscribe("/chat/conversation/1")
        val user = harness.client.subscribe("/user/u-1")
        with(harness) { connected() }
        with(harness) { confirmSubscriptions() }
        assertEquals(1, fetches)

        harness.connection.drop()
        runCurrent()
        assertEquals(RealtimeConnectionState.Reconnecting, harness.client.state.value)
        assertEquals(RealtimeSubscriptionState.Pending, room.state.value)
        assertEquals(1, harness.transport.connections.size)

        // First failure: 1 s halved by a random 0.
        advanceTimeBy(499.milliseconds)
        runCurrent()
        assertEquals(1, harness.transport.connections.size)
        advanceTimeBy(1.milliseconds)
        runCurrent()
        assertEquals(2, harness.transport.connections.size)

        harness.connection.acknowledge()
        runCurrent()
        assertEquals(RealtimeConnectionState.Connected, harness.client.state.value)
        assertEquals(
            setOf(JsonPrimitive("/chat/conversation/1"), JsonPrimitive("/user/u-1")),
            harness.subscribeFrames().map { it["channel"] }.toSet(),
        )
        with(harness) { confirmSubscriptions() }
        assertEquals(RealtimeSubscriptionState.Active, room.state.value)
        assertEquals(RealtimeSubscriptionState.Active, user.state.value)
        assertEquals(1, reconnections)
        assertEquals(2, fetches)
    }

    @Test
    fun failuresInARowWaitLongerAndTheNetworkComingBackSkipsTheWait() = runTest {
        val harness = Harness(this, random = 1.0)
        harness.transport.failNextConnect()
        harness.transport.failNextConnect()
        runCurrent()
        harness.client.connect()
        runCurrent()
        assertTrue(harness.transport.connections.isEmpty())
        advanceTimeBy(1.seconds)
        runCurrent()
        assertTrue(harness.transport.connections.isEmpty())
        // Second failure: 2 s.
        advanceTimeBy(1999.milliseconds)
        runCurrent()
        assertTrue(harness.transport.connections.isEmpty())
        harness.connectivity.reconnected()
        runCurrent()
        assertEquals(1, harness.transport.connections.size)
        assertEquals(RealtimeConnectionState.Connecting, harness.client.state.value)
    }

    @Test
    fun noMessageWithinTheConnectionTimeoutOpensAnotherConnection() = runTest {
        val harness = Harness(this)
        harness.client.connect()
        runCurrent()
        harness.connection.acknowledge(connectionTimeoutMs = 1000)
        runCurrent()
        advanceTimeBy(900.milliseconds)
        harness.connection.deliver("""{"type":"ka"}""")
        runCurrent()
        advanceTimeBy(900.milliseconds)
        runCurrent()
        assertEquals(1, harness.transport.connections.size)
        assertFalse(harness.transport.connections[0].isClosed)
        advanceTimeBy(100.milliseconds)
        runCurrent()
        assertTrue(harness.transport.connections[0].isClosed)
        assertEquals(RealtimeConnectionState.Reconnecting, harness.client.state.value)
    }

    @Test
    fun noAckWithinTheConnectTimeoutIsAFailure() = runTest {
        val harness = Harness(this)
        harness.client.connect()
        runCurrent()
        advanceTimeBy(10.seconds)
        runCurrent()
        assertTrue(harness.transport.connections[0].isClosed)
        assertTrue(harness.client.state.value != RealtimeConnectionState.Connected)
    }

    @Test
    fun theBackgroundClosesTheConnectionAndTheForegroundOpensItAsAReconnection() = runTest {
        val harness = Harness(this)
        var reconnections = 0
        backgroundScope.launch { harness.client.reconnections.collect { reconnections += 1 } }
        val room = harness.client.subscribe("/user/u-1")
        runCurrent()
        with(harness) { connected() }
        with(harness) { confirmSubscriptions() }

        harness.lifecycle.enteredBackground()
        runCurrent()
        assertEquals(RealtimeConnectionState.Disconnected, harness.client.state.value)
        assertTrue(harness.transport.connections[0].isClosed)
        assertEquals(RealtimeSubscriptionState.Pending, room.state.value)

        harness.lifecycle.enteredForeground()
        runCurrent()
        assertEquals(RealtimeConnectionState.Reconnecting, harness.client.state.value)
        harness.connection.acknowledge()
        runCurrent()
        assertEquals(RealtimeConnectionState.Connected, harness.client.state.value)
        assertEquals(1, harness.subscribeFrames().size)
        assertEquals(1, reconnections)
    }

    @Test
    fun aRefusedUpgradeRefreshesTheAuthorizationBeforeTheNextTry() = runTest {
        val harness = Harness(this)
        harness.transport.failNextConnect(RealtimeTransportException.HandshakeRejected(401))
        harness.client.connect()
        runCurrent()
        advanceTimeBy(500.milliseconds)
        runCurrent()
        assertEquals(1, harness.tokens.refreshes)
        assertEquals(
            RealtimeMessages.authorizationSubprotocol(mapOf("Authorization" to "token-2", "host" to configuration.host)),
            harness.connection.protocols[1],
        )
    }

    @Test
    fun disconnectStopsAndResetLetsEveryChannelGo() = runTest {
        val harness = Harness(this)
        val room = harness.client.subscribe("/user/u-1")
        with(harness) { connected() }
        harness.client.disconnect()
        runCurrent()
        assertEquals(RealtimeConnectionState.Disconnected, harness.client.state.value)
        assertTrue(harness.connection.isClosed)
        advanceTimeBy(60.seconds)
        runCurrent()
        assertEquals(1, harness.transport.connections.size)
        assertEquals(RealtimeSubscriptionState.Pending, room.state.value)

        harness.client.reset()
        assertEquals(RealtimeSubscriptionState.Closed, room.state.value)
        assertTrue(harness.client.subscribedChannels.isEmpty())
    }

    @Test
    fun theConfigurationReadsTheRealtimeEndpointFromTheHttpOne() {
        val derived = RealtimeConfiguration.fromHttpEndpoint("https://abc.appsync-api.us-east-1.amazonaws.com/event")!!
        assertEquals("wss://abc.appsync-realtime-api.us-east-1.amazonaws.com/event/realtime", derived.url)
        assertEquals("abc.appsync-api.us-east-1.amazonaws.com", derived.host)
        assertEquals("wss://api.example.com/event/realtime", RealtimeConfiguration.fromHttpEndpoint("https://api.example.com/event")!!.url)
    }
}
