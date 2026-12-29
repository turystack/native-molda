package com.turystack.molda.realtime

import com.turystack.molda.query.AppLifecycle
import com.turystack.molda.query.Connectivity
import com.turystack.molda.query.ManualConnectivity
import com.turystack.molda.query.QueryClient
import com.turystack.molda.query.QueryKey
import com.turystack.molda.runtime.BearerTokenProvider
import com.turystack.molda.runtime.MoldaDecodingJson
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.DeserializationStrategy
import kotlinx.serialization.json.JsonElement
import java.util.UUID
import kotlin.coroutines.coroutineContext
import kotlin.random.Random
import kotlin.time.Duration
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds

/** Where the realtime connection stands. */
public enum class RealtimeConnectionState {
    /** Not connected, and not trying: before `connect()`, after `disconnect()`, and while the app is in the background. */
    Disconnected,

    /** Opening the first connection since `connect()`. */
    Connecting,

    /** Open and acknowledged. */
    Connected,

    /** The connection was lost (or the app came back): opening it again, waiting between tries. */
    Reconnecting,
}

/** A subscription the server refused: its `subscribe_error`. */
public data class RealtimeSubscriptionError(
    /** As the server names it (`UnauthorizedException`, `SubscriptionProcessingError`, …). */
    val errorType: String,
    val message: String,
) {
    /** The authorizer refused it: the error type names `Unauthorized`. */
    val isUnauthorized: Boolean get() = errorType.contains("unauthorized", ignoreCase = true)
}

/** Where one channel's subscription stands. */
public sealed interface RealtimeSubscriptionState {
    /** Waiting for the connection, or for the server's answer. */
    public data object Pending : RealtimeSubscriptionState

    /** The server confirmed it: its events arrive. */
    public data object Active : RealtimeSubscriptionState

    /** The server refused it. It is not tried again on its own: a new `subscribe` to the channel tries once more. */
    public data class Failed(val error: RealtimeSubscriptionError) : RealtimeSubscriptionState

    /** Unsubscribed (or the client was `reset`). */
    public data object Closed : RealtimeSubscriptionState
}

/** One event from a channel: the decoded JSON of one entry of a `data` message. */
public data class RealtimeEvent(
    /** The channel it came on: `/chat/conversation/42`. */
    val channel: String,
    /** The payload's `type`, when it has one: what handlers are registered by. */
    val type: String?,
    val payload: JsonElement,
) {
    /** The payload as a generated type, read as the client reads answers. */
    public fun <Value> decode(deserializer: DeserializationStrategy<Value>): Value =
        MoldaDecodingJson.decodeFromJsonElement(deserializer, payload)
}

/** Where the Event API is and how long the client waits. */
public data class RealtimeConfiguration(
    /** The realtime endpoint: `wss://<id>.appsync-realtime-api.<region>.amazonaws.com/event/realtime`. */
    val url: String,
    /** The HTTP endpoint's host: AppSync reads it in the authorization of the connection and of each subscription. */
    val host: String,
    /** How long a connection may take to be acknowledged. */
    val connectTimeout: Duration = 10.seconds,
    /** The first wait after a lost connection; each next one doubles, up to [maximumBackoff]. */
    val initialBackoff: Duration = 1.seconds,
    val maximumBackoff: Duration = 30.seconds,
) {
    public companion object {
        /**
         * From the Event API's HTTP endpoint (`https://<id>.appsync-api.<region>.amazonaws.com/event`, or a custom
         * domain's): the realtime URL is the same with `appsync-realtime-api` and `/event/realtime`.
         */
        public fun fromHttpEndpoint(httpEndpoint: String): RealtimeConfiguration? {
            val host = runCatching { java.net.URI(httpEndpoint).host }.getOrNull() ?: return null
            val realtimeHost = host.replace(".appsync-api.", ".appsync-realtime-api.")
            return RealtimeConfiguration("wss://$realtimeHost/event/realtime", host)
        }
    }
}

/**
 * The headers that authorize a connection and each subscription (the client adds `host`), and how to get new ones when
 * the authorizer refuses them.
 */
public class RealtimeAuthorization(
    internal val headers: suspend () -> Map<String, String>,
    internal val refresh: (suspend () -> Unit)? = null,
) {
    public companion object {
        /**
         * `Authorization: <token>` from the app's [BearerTokenProvider], the one `BearerAuthMiddleware` reads (Cognito,
         * OIDC or a Lambda authorizer). [scheme] prefixes it (`"Bearer"`); AppSync's examples send the token alone.
         */
        public fun token(provider: BearerTokenProvider, scheme: String? = null): RealtimeAuthorization =
            RealtimeAuthorization(
                headers = {
                    val token = provider.token()
                    if (token == null) emptyMap() else mapOf("Authorization" to (scheme?.let { "$it $token" } ?: token))
                },
                refresh = { provider.refreshToken() },
            )

        /** `x-api-key: <key>`. */
        public fun apiKey(key: String): RealtimeAuthorization = RealtimeAuthorization(headers = { mapOf("x-api-key" to key) })
    }
}

/** A screen's hold on one channel. Two subscriptions to a channel share one on the server, unsubscribed with the last. */
public class RealtimeSubscription internal constructor(
    public val channel: String,
    private val held: RealtimeChannel,
    private val client: RealtimeClient,
) {
    private val mutableState = MutableStateFlow(held.state)

    /** Where it stands. */
    public val state: StateFlow<RealtimeSubscriptionState> = mutableState.asStateFlow()

    internal fun update(state: RealtimeSubscriptionState) {
        if (mutableState.value != RealtimeSubscriptionState.Closed) mutableState.value = state
    }

    /** Lets go of the channel. */
    public fun unsubscribe() {
        if (mutableState.value == RealtimeSubscriptionState.Closed) return
        mutableState.value = RealtimeSubscriptionState.Closed
        client.release(held, this)
    }
}

/** One channel as the client holds it: its id on the current connection and its state. Guarded by the client's lock. */
internal class RealtimeChannel(val channel: String) {
    var state: RealtimeSubscriptionState = RealtimeSubscriptionState.Pending
        private set
    val holders = ArrayList<RealtimeSubscription>()
    var subscriptionId: String? = null
    var refreshedAuthorization = false

    fun moveTo(state: RealtimeSubscriptionState) {
        this.state = state
        holders.toList().forEach { it.update(state) }
    }
}

/** Removes a handler registered with [RealtimeClient.on]. */
public class RealtimeHandler internal constructor(private val remove: (RealtimeHandler) -> Unit) {
    public fun cancel() {
        remove(this)
    }
}

/**
 * A realtime connection to an AWS AppSync Events API: one WebSocket, many channels. The rules are Swift's
 * `RealtimeClient` (ARCHITECTURE.md, "Realtime"):
 *
 * ```kotlin
 * val realtime = RealtimeClient(
 *     applicationScope,
 *     RealtimeConfiguration.fromHttpEndpoint("https://abc.appsync-api.us-east-1.amazonaws.com/event")!!,
 *     RealtimeAuthorization.token(session),
 *     KtorWebSocketTransport(HttpClient(OkHttp) { install(WebSockets) }),
 *     queryClient = queryClient,
 *     appLifecycle = ProcessAppLifecycle(),
 * )
 * realtime.on("message.created") { event -> … }              // by the payload's `type`
 * realtime.connect()
 * val room = realtime.subscribe("/chat/conversation/$id")      // while the screen is open
 * room.unsubscribe()
 * ```
 *
 * - The connection offers `aws-appsync-event-ws` and `header-<authorization>`, sends `connection_init` and waits
 *   [RealtimeConfiguration.connectTimeout] for `connection_ack`. Every message restarts the watch; none within the
 *   ack's `connectionTimeoutMs` closes the connection and opens another.
 * - A lost connection is opened again after a wait that starts at `initialBackoff`, doubles each try up to
 *   `maximumBackoff`, and takes a random half to all of it; the connection coming back skips the wait. A refused
 *   upgrade (401, 403) refreshes the authorization first.
 * - Every channel held is subscribed again on each new connection. A `subscribe_error` naming `Unauthorized` refreshes
 *   the authorization and tries once more; any other refusal, or a second one, leaves it `Failed` until a new
 *   `subscribe`.
 * - Each acknowledged connection after the first since [connect] is a reconnection: [invalidatesOnReconnect] (every key
 *   by default) is invalidated in [queryClient], and [reconnections] (this client is a [Connectivity]) tells the rest.
 * - The app going to the background closes the connection (`Disconnected`); its return opens it.
 * - Handlers run in [scope], by the payload's `type` and for [EVERY_TYPE].
 *
 * AppSync allows 200 subscriptions per connection by default, an adjustable quota
 * (https://docs.aws.amazon.com/general/latest/gr/appsync.html); the client does not count them. Safe from any thread.
 */
public class RealtimeClient(
    private val scope: CoroutineScope,
    public val configuration: RealtimeConfiguration,
    private val authorization: RealtimeAuthorization,
    private val transport: RealtimeTransport,
    private val queryClient: QueryClient? = null,
    private val invalidatesOnReconnect: List<QueryKey> = listOf(QueryKey(emptyList())),
    appLifecycle: AppLifecycle? = null,
    connectivity: Connectivity? = null,
    private val random: () -> Double = { Random.nextDouble() },
) : Connectivity {
    private val lock = Any()
    private val mutableState = MutableStateFlow(RealtimeConnectionState.Disconnected)
    private val reconnectionSignal = ManualConnectivity()
    private val channels = LinkedHashMap<String, RealtimeChannel>()
    private val handlers = HashMap<String, LinkedHashMap<RealtimeHandler, (RealtimeEvent) -> Unit>>()

    private var isWanted = false
    private var isInBackground = false
    private var hasConnectedSinceStart = false
    private var loopJob: Job? = null
    private var connection: RealtimeConnection? = null
    private var watchdog: Job? = null
    private var backoffJob: Job? = null
    private var sendTail: Job? = null
    private var keepAliveTimeout: Duration = 300_000.milliseconds

    /** Where the connection stands. */
    public val state: StateFlow<RealtimeConnectionState> = mutableState.asStateFlow()

    /** An event for each reconnection: what a `QueryClient` or an `Outbox` listens to as a [Connectivity]. */
    override val reconnections: Flow<Unit> get() = reconnectionSignal.reconnections

    init {
        appLifecycle?.let { lifecycle ->
            scope.launch { lifecycle.backgrounds.collect { enteredBackground() } }
            scope.launch { lifecycle.foregrounds.collect { enteredForeground() } }
        }
        connectivity?.let { source -> scope.launch { source.reconnections.collect { synchronized(lock) { backoffJob?.cancel() } } } }
    }

    // Connection

    /** Opens the connection and keeps it open (again after each loss) until [disconnect]. */
    public fun connect() {
        synchronized(lock) {
            if (isWanted) return
            isWanted = true
            hasConnectedSinceStart = false
            if (!isInBackground) startLoopLocked()
        }
    }

    /** Closes the connection and stops reopening it. The channels stay held: [connect] subscribes them again. */
    public fun disconnect() {
        synchronized(lock) {
            isWanted = false
            stopLoopLocked()
        }
    }

    /** [disconnect], and every channel let go (each subscription `Closed`): on sign-out. */
    public fun reset() {
        synchronized(lock) {
            isWanted = false
            stopLoopLocked()
            channels.values.forEach { it.moveTo(RealtimeSubscriptionState.Closed) }
            channels.clear()
        }
    }

    // Channels

    /**
     * Holds [channel] (`/chat/conversation/42`; a missing leading `/` is added) until the returned subscription's
     * `unsubscribe()`. A channel already held is shared; one the server refused is tried once more.
     */
    public fun subscribe(channel: String): RealtimeSubscription {
        val name = if (channel.startsWith("/")) channel else "/$channel"
        return synchronized(lock) {
            val existing = channels[name]
            val held = existing ?: RealtimeChannel(name).also { channels[name] = it }
            if (existing == null) {
                sendSubscribeLocked(held)
            } else if (existing.state is RealtimeSubscriptionState.Failed) {
                existing.moveTo(RealtimeSubscriptionState.Pending)
                existing.refreshedAuthorization = false
                sendSubscribeLocked(existing)
            }
            RealtimeSubscription(name, held, this).also { held.holders.add(it) }
        }
    }

    /** The channels held now, sorted. */
    public val subscribedChannels: List<String> get() = synchronized(lock) { channels.keys.sorted() }

    internal fun release(held: RealtimeChannel, subscription: RealtimeSubscription) {
        synchronized(lock) {
            held.holders.remove(subscription)
            if (held.holders.isNotEmpty() || channels[held.channel] !== held) return
            channels.remove(held.channel)
            held.moveTo(RealtimeSubscriptionState.Closed)
            val id = held.subscriptionId
            val open = connection
            if (id != null && open != null && mutableState.value == RealtimeConnectionState.Connected) {
                enqueueSendLocked(open) { RealtimeMessages.unsubscribe(id) }
            }
        }
    }

    // Handlers

    /** Calls [handler] with every event whose payload's `type` is [type] ([EVERY_TYPE] for all), until cancelled. */
    public fun on(type: String, handler: (RealtimeEvent) -> Unit): RealtimeHandler {
        val registration = RealtimeHandler { removed -> synchronized(lock) { handlers[type]?.remove(removed) } }
        synchronized(lock) { handlers.getOrPut(type) { LinkedHashMap() }[registration] = handler }
        return registration
    }

    // Lifecycle

    private fun enteredBackground() {
        synchronized(lock) {
            isInBackground = true
            if (isWanted) stopLoopLocked()
        }
    }

    private fun enteredForeground() {
        synchronized(lock) {
            if (!isInBackground) return
            isInBackground = false
            if (isWanted && loopJob == null) startLoopLocked()
        }
    }

    // Loop

    private fun startLoopLocked() {
        if (loopJob != null) return
        loopJob = scope.launch { run() }
    }

    private fun stopLoopLocked() {
        loopJob?.cancel()
        loopJob = null
        backoffJob?.cancel()
        watchdog?.cancel()
        watchdog = null
        connection?.close()
        connection = null
        channels.values.filter { it.state == RealtimeSubscriptionState.Active }.forEach { it.moveTo(RealtimeSubscriptionState.Pending) }
        mutableState.value = RealtimeConnectionState.Disconnected
    }

    private suspend fun run() {
        var failures = 0
        var refreshFirst = false
        while (coroutineContext.isActive) {
            synchronized(lock) {
                mutableState.value = if (hasConnectedSinceStart) RealtimeConnectionState.Reconnecting else RealtimeConnectionState.Connecting
            }
            if (refreshFirst) {
                refreshFirst = false
                try {
                    authorization.refresh?.invoke()
                } catch (cancellation: CancellationException) {
                    throw cancellation
                } catch (_: Exception) {
                    // The next try reads whatever token there is.
                }
            }
            var opened: RealtimeConnection? = null
            try {
                val open = open()
                opened = open
                val isReconnection = synchronized(lock) {
                    if (!coroutineContext.isActive) {
                        open.close()
                        return
                    }
                    failures = 0
                    val isReconnection = hasConnectedSinceStart
                    hasConnectedSinceStart = true
                    connection = open
                    mutableState.value = RealtimeConnectionState.Connected
                    channels.values.filter { it.state !is RealtimeSubscriptionState.Failed }.forEach { channel ->
                        channel.moveTo(RealtimeSubscriptionState.Pending)
                        channel.refreshedAuthorization = false
                        sendSubscribeLocked(channel)
                    }
                    isReconnection
                }
                if (isReconnection) reconnected()
                read(open)
            } catch (cancellation: CancellationException) {
                opened?.close()
                throw cancellation
            } catch (rejected: RealtimeTransportException.HandshakeRejected) {
                refreshFirst = true
            } catch (refused: RealtimeConnectionRefused) {
                refreshFirst = refused.unauthorized
            } catch (_: Exception) {
                // Lost: opened again below.
            }
            opened?.close()
            synchronized(lock) {
                // A disconnect() while this ran already cleaned up, and a new loop may own the state.
                if (!coroutineContext.isActive) return
                watchdog?.cancel()
                watchdog = null
                connection = null
                channels.values.filter { it.state == RealtimeSubscriptionState.Active }
                    .forEach { it.moveTo(RealtimeSubscriptionState.Pending) }
                mutableState.value = RealtimeConnectionState.Reconnecting
            }
            failures += 1
            waitBeforeRetry(failures)
        }
    }

    /** Opens a connection and waits for its acknowledgement. */
    private suspend fun open(): RealtimeConnection {
        val headers = authorization.headers() + ("host" to configuration.host)
        val open = transport.connect(
            configuration.url,
            listOf(RealtimeMessages.SUBPROTOCOL, RealtimeMessages.authorizationSubprotocol(headers)),
        )
        arm(open, configuration.connectTimeout)
        try {
            open.send(RealtimeMessages.connectionInit())
            while (true) {
                val message = RealtimeMessages.Incoming.parse(open.receive()) ?: continue
                when (message.type) {
                    "connection_ack" -> {
                        val timeout = (message.connectionTimeoutMs ?: 300_000).milliseconds
                        synchronized(lock) { keepAliveTimeout = timeout }
                        arm(open, timeout)
                        return open
                    }
                    "connection_error", "error" ->
                        throw RealtimeConnectionRefused(message.errors.any { it.first.contains("unauthorized", ignoreCase = true) })
                }
            }
        } catch (failure: Throwable) {
            open.close()
            throw failure
        }
    }

    /** Reads until the connection is lost, restarting the keep-alive watch on every message. */
    private suspend fun read(open: RealtimeConnection) {
        while (coroutineContext.isActive) {
            val text = open.receive()
            arm(open, synchronized(lock) { keepAliveTimeout })
            val message = RealtimeMessages.Incoming.parse(text) ?: continue
            when (message.type) {
                "subscribe_success" -> synchronized(lock) { channelWithId(message.id)?.moveTo(RealtimeSubscriptionState.Active) }
                "subscribe_error" -> subscribeRefused(message)
                "data" -> {
                    val (channel, targets) = synchronized(lock) {
                        val channel = channelWithId(message.id) ?: return@synchronized null to emptyList()
                        channel.channel to message.events.map { payload ->
                            val event = RealtimeEvent(channel.channel, RealtimeMessages.typeOf(payload), payload)
                            event to (event.type?.let { handlers[it]?.values?.toList() }.orEmpty() + handlers[EVERY_TYPE]?.values?.toList().orEmpty())
                        }
                    }
                    if (channel != null) targets.forEach { (event, eventHandlers) -> eventHandlers.forEach { it(event) } }
                }
                "connection_error" -> return
                // `ka` restarted the watch above; `unsubscribe_success`, `unsubscribe_error` and `broadcast_error` need nothing.
                else -> Unit
            }
        }
    }

    private suspend fun subscribeRefused(message: RealtimeMessages.Incoming) {
        val first = message.errors.firstOrNull()
        val error = RealtimeSubscriptionError(first?.first ?: "", first?.second ?: "")
        val refresh = authorization.refresh
        val channel = synchronized(lock) {
            val channel = channelWithId(message.id) ?: return
            channel.subscriptionId = null
            if (!error.isUnauthorized || channel.refreshedAuthorization || refresh == null) {
                channel.moveTo(RealtimeSubscriptionState.Failed(error))
                return
            }
            channel.refreshedAuthorization = true
            channel
        }
        try {
            refresh?.invoke()
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (_: Exception) {
            // The second subscribe says whether the token was still good.
        }
        synchronized(lock) { if (channels[channel.channel] === channel) sendSubscribeLocked(channel) }
    }

    /** Closes [open] when nothing comes within [timeout]. */
    private fun arm(open: RealtimeConnection, timeout: Duration) {
        synchronized(lock) {
            watchdog?.cancel()
            watchdog = scope.launch {
                delay(timeout)
                open.close()
            }
        }
    }

    private suspend fun waitBeforeRetry(failures: Int) {
        val wait = backoff(failures, configuration.initialBackoff, configuration.maximumBackoff, random())
        val job = synchronized(lock) { scope.launch { delay(wait) }.also { backoffJob = it } }
        job.join()
        synchronized(lock) { if (backoffJob === job) backoffJob = null }
    }

    private fun reconnected() {
        queryClient?.let { client -> invalidatesOnReconnect.forEach(client::invalidate) }
        reconnectionSignal.reconnected()
    }

    // Sending

    private fun sendSubscribeLocked(channel: RealtimeChannel) {
        val open = connection ?: return
        if (mutableState.value != RealtimeConnectionState.Connected) return
        val id = UUID.randomUUID().toString()
        channel.subscriptionId = id
        val name = channel.channel
        enqueueSendLocked(open) {
            val headers = try {
                authorization.headers()
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (_: Exception) {
                emptyMap()
            }
            RealtimeMessages.subscribe(id, name, headers + ("host" to configuration.host))
        }
    }

    /** Sends in the order asked, each after the one before. */
    private fun enqueueSendLocked(open: RealtimeConnection, text: suspend () -> String) {
        val previous = sendTail
        sendTail = scope.launch {
            previous?.join()
            try {
                open.send(text())
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (_: Exception) {
                // The connection is going: the next one subscribes again.
            }
        }
    }

    private fun channelWithId(id: String?): RealtimeChannel? = id?.let { wanted -> channels.values.firstOrNull { it.subscriptionId == wanted } }

    public companion object {
        /** What [on] takes to hear every event, whatever its type. */
        public const val EVERY_TYPE: String = "*"

        /**
         * The wait after the [failures]-th failed try in a row: [initial] doubled per failure after the first, at most
         * [maximum], times a random half to all of it ([random] in 0..1).
         */
        internal fun backoff(failures: Int, initial: Duration, maximum: Duration, random: Double): Duration {
            var base = initial
            var doublings = maxOf(failures, 1) - 1
            while (doublings > 0 && base < maximum) {
                base *= 2
                doublings -= 1
            }
            return minOf(base, maximum) * (0.5 + 0.5 * random)
        }
    }
}

/** The server refused the connection before acknowledging it. */
internal class RealtimeConnectionRefused(val unauthorized: Boolean) : Exception("The realtime connection was refused")
