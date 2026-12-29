package com.turystack.molda.realtime

import io.ktor.client.HttpClient
import io.ktor.client.plugins.ResponseException
import io.ktor.client.plugins.websocket.DefaultClientWebSocketSession
import io.ktor.client.plugins.websocket.webSocketSession
import io.ktor.client.request.header
import io.ktor.http.HttpHeaders
import io.ktor.websocket.Frame
import io.ktor.websocket.readBytes
import io.ktor.websocket.readText
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.ClosedReceiveChannelException

/**
 * Opens WebSocket connections for [RealtimeClient]. [KtorWebSocketTransport] is the default kind;
 * [ManualRealtimeTransport] stands in for the server in tests and previews.
 */
public fun interface RealtimeTransport {
    /** Opens [url], offering [protocols] as `Sec-WebSocket-Protocol`. */
    public suspend fun connect(url: String, protocols: List<String>): RealtimeConnection
}

/** One open WebSocket: text frames out and in. */
public interface RealtimeConnection {
    public suspend fun send(text: String)

    /** The next text frame; throws once the connection is closed or lost. */
    public suspend fun receive(): String

    /** Closes it; a [receive] waiting throws. */
    public fun close()
}

/** Why a transport gave up. */
public sealed class RealtimeTransportException(message: String) : Exception(message) {
    /** The connection is closed. */
    public class Closed : RealtimeTransportException("The realtime connection is closed")

    /** The server refused the upgrade with this HTTP [status] (401 or 403: the authorization). */
    public class HandshakeRejected(public val status: Int) : RealtimeTransportException("The realtime handshake was refused with $status")
}

/**
 * Ktor's WebSockets plugin, which the [client] must install (`install(WebSockets)`) on an engine that has WebSockets
 * (OkHttp, CIO, Java; not Android's own engine). The subprotocols travel as `Sec-WebSocket-Protocol`.
 */
public class KtorWebSocketTransport(private val client: HttpClient) : RealtimeTransport {
    override suspend fun connect(url: String, protocols: List<String>): RealtimeConnection {
        val session = try {
            client.webSocketSession(url) { header(HttpHeaders.SecWebSocketProtocol, protocols.joinToString(", ")) }
        } catch (rejection: ResponseException) {
            val status = rejection.response.status.value
            if (status == 401 || status == 403) throw RealtimeTransportException.HandshakeRejected(status)
            throw rejection
        }
        return KtorWebSocketConnection(session)
    }
}

private class KtorWebSocketConnection(private val session: DefaultClientWebSocketSession) : RealtimeConnection {
    override suspend fun send(text: String) {
        session.outgoing.send(Frame.Text(text))
    }

    override suspend fun receive(): String {
        while (true) {
            val frame = try {
                session.incoming.receive()
            } catch (_: ClosedReceiveChannelException) {
                throw RealtimeTransportException.Closed()
            }
            when (frame) {
                is Frame.Text -> return frame.readText()
                is Frame.Binary -> return frame.readBytes().decodeToString()
                else -> continue
            }
        }
    }

    override fun close() {
        session.cancel()
    }
}

/**
 * A transport the test plays the server on: every [connect] makes a [ManualRealtimeConnection] (or throws the next of
 * the failures queued by [failNextConnect]), whose frames the test reads and answers.
 */
public class ManualRealtimeTransport : RealtimeTransport {
    private val lock = Any()
    private val opened = ArrayList<ManualRealtimeConnection>()
    private val queuedFailures = ArrayDeque<Exception>()

    /** Every connection opened, in order. */
    public val connections: List<ManualRealtimeConnection> get() = synchronized(lock) { opened.toList() }

    /** The next [connect] throws [error] (one per call). */
    public fun failNextConnect(error: Exception = RealtimeTransportException.Closed()) {
        synchronized(lock) { queuedFailures.addLast(error) }
    }

    override suspend fun connect(url: String, protocols: List<String>): RealtimeConnection =
        synchronized(lock) {
            queuedFailures.removeFirstOrNull()?.let { throw it }
            ManualRealtimeConnection(url, protocols).also { opened.add(it) }
        }
}

/** One connection of [ManualRealtimeTransport]: what the client sent, and what the test delivers. */
public class ManualRealtimeConnection internal constructor(
    public val url: String,
    public val protocols: List<String>,
) : RealtimeConnection {
    private val lock = Any()
    private val inbox = ArrayDeque<String>()
    private var waiter: CompletableDeferred<String>? = null
    private var closed = false
    private val sentFrames = ArrayList<String>()

    /** Every frame the client sent, in order. */
    public val sent: List<String> get() = synchronized(lock) { sentFrames.toList() }

    /** Whether the client (or the test) closed it. */
    public val isClosed: Boolean get() = synchronized(lock) { closed }

    override suspend fun send(text: String) {
        synchronized(lock) {
            if (closed) throw RealtimeTransportException.Closed()
            sentFrames.add(text)
        }
    }

    override suspend fun receive(): String {
        val waiting = synchronized(lock) {
            inbox.removeFirstOrNull()?.let { return it }
            if (closed) throw RealtimeTransportException.Closed()
            CompletableDeferred<String>().also { waiter = it }
        }
        try {
            return waiting.await()
        } catch (cancellation: CancellationException) {
            synchronized(lock) { if (waiter === waiting) waiter = null }
            throw cancellation
        }
    }

    override fun close() {
        val waiting = synchronized(lock) {
            closed = true
            waiter.also { waiter = null }
        }
        waiting?.completeExceptionally(RealtimeTransportException.Closed())
    }

    /** The server sends [text]. */
    public fun deliver(text: String) {
        val waiting = synchronized(lock) {
            if (closed) return
            val current = waiter
            if (current == null) inbox.addLast(text) else waiter = null
            current
        }
        waiting?.complete(text)
    }

    /** The server accepts the connection: `connection_ack` with `connectionTimeoutMs`. */
    public fun acknowledge(connectionTimeoutMs: Int = 300_000) {
        deliver("""{"type":"connection_ack","connectionTimeoutMs":$connectionTimeoutMs}""")
    }

    /** The connection is lost (the network dropped, the server closed it). */
    public fun drop() {
        close()
    }
}
