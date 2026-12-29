package com.turystack.molda.query

import com.turystack.molda.runtime.ApiException
import com.turystack.molda.runtime.DateTimeFormat
import com.turystack.molda.runtime.HttpRequest
import com.turystack.molda.runtime.MoldaDecodingJson
import com.turystack.molda.runtime.MoldaException
import com.turystack.molda.runtime.MoldaJson
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.datetime.Clock
import kotlinx.datetime.Instant
import kotlinx.serialization.KSerializer
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonPrimitive

/** Where a write waiting in an [Outbox] stands. */
public enum class OutboxItemState {
    /** Waiting for its turn, or for the connection to come back. */
    Pending,

    /** On its way now. */
    Sending,

    /** Refused (a 4xx, a validation, an answer that did not decode) or out of attempts: it waits for retry or discard. */
    Failed,
}

/** One write in an [Outbox]: its input, the idempotency key every send of it carries (also its id), and where it stands. */
public data class OutboxItem<Input>(
    val idempotencyKey: String,
    val input: Input,
    val enqueuedAt: Instant,
    val state: OutboxItemState,
    /** How many sends of it ended, this run and the ones before. */
    val attempts: Int,
    /** What the last send ended with; null before any, and after a restore. */
    val error: MoldaException? = null,
) {
    val id: String get() = idempotencyKey
}

/**
 * Writes kept until they are sent: a chat's messages typed offline, sent in order when the connection comes back.
 * Opt-in: an app makes one per kind of write that may wait. The rules are Swift's `Outbox` (ARCHITECTURE.md, "Offline
 * outbox"):
 *
 * ```kotlin
 * val outbox = Outbox(
 *     applicationScope,
 *     SendMessageBody.serializer(),
 *     store = FileQueryCacheStore(File(context.noBackupFilesDir, "outbox.json")),
 *     send = { body, key -> api.message.sendMessage(body.conversationId, body, idempotencyKey = key) },
 *     onSent = { item, message -> messages.confirm(item.idempotencyKey, message) },
 *     onFailed = { item, _ -> messages.fail(item.idempotencyKey) },
 * )
 * outbox.enqueue(body)   // sent now if it can be, else later
 * ```
 *
 * - Items are sent one at a time, in the order they were enqueued, each with its [OutboxItem.idempotencyKey].
 * - Enqueuing a key already in the outbox changes nothing and returns the item there.
 * - No answer, a 5xx, a 408 or a 429 leaves the item `Pending` and stops the flush; it is sent again on the next flush
 *   (an [enqueue], the connection coming back, the app returning to the foreground, [flush]). After [maximumAttempts]
 *   such ends it is `Failed`.
 * - Any other failure makes it `Failed`, [onFailed] is called, and the flush goes on with the next item.
 * - [retry] puts a failed item back to `Pending` and flushes; [discard] removes an item that is not being sent.
 * - With a [store], the outbox reads it back as soon as it is made ([restore] waits for that) and writes the items after
 *   every change from then on; a `Sending` item comes back `Pending`. [clear] (sign-out) empties it and removes the
 *   store.
 *
 * Outside an outbox a mutation is never retried. Safe from any thread; sends run in [scope].
 */
public class Outbox<Input, Output>(
    private val scope: CoroutineScope,
    private val inputSerializer: KSerializer<Input>,
    private val store: QueryCacheStore? = null,
    maximumAttempts: Int = 5,
    appLifecycle: AppLifecycle? = null,
    connectivity: Connectivity? = null,
    private val clock: Clock = Clock.System,
    private val send: suspend (input: Input, idempotencyKey: String) -> Output,
    private val onSent: ((OutboxItem<Input>, Output) -> Unit)? = null,
    private val onFailed: ((OutboxItem<Input>, MoldaException) -> Unit)? = null,
) {
    public val maximumAttempts: Int = maxOf(1, maximumAttempts)

    private val lock = Any()
    private val mutableItems = MutableStateFlow<List<OutboxItem<Input>>>(emptyList())
    private var flushJob: Job? = null
    private var storeTail: Job? = null
    private var generation = 0

    // The store is read once, at start; nothing is written before, so what it holds is never lost.
    private val restored = CompletableDeferred<Int>()
    private var isRestored = store == null

    /** The items, in the order they are sent. */
    public val items: StateFlow<List<OutboxItem<Input>>> = mutableItems.asStateFlow()

    init {
        if (store == null) restored.complete(0) else scope.launch { restored.complete(readStore()) }
        appLifecycle?.let { lifecycle -> scope.launch { lifecycle.foregrounds.collect { startFlush() } } }
        connectivity?.let { source -> scope.launch { source.reconnections.collect { startFlush() } } }
    }

    /** Adds a write and starts a flush. A key already in the outbox returns its item unchanged. */
    public fun enqueue(input: Input, idempotencyKey: String = HttpRequest.newIdempotencyKey()): OutboxItem<Input> {
        val item = synchronized(lock) {
            mutableItems.value.firstOrNull { it.idempotencyKey == idempotencyKey }?.let { return it }
            OutboxItem(idempotencyKey, input, clock.now(), OutboxItemState.Pending, attempts = 0).also {
                mutableItems.value = mutableItems.value + it
                persistLocked()
            }
        }
        startFlush()
        return item
    }

    /** Sends every pending item, in order, and waits; joins a flush in flight. */
    public suspend fun flush() {
        startFlush().join()
    }

    /** A failed item back to `Pending`, then a flush. */
    public fun retry(idempotencyKey: String) {
        synchronized(lock) {
            val current = mutableItems.value.firstOrNull { it.idempotencyKey == idempotencyKey } ?: return
            if (current.state != OutboxItemState.Failed) return
            replaceLocked(idempotencyKey) { it.copy(state = OutboxItemState.Pending, attempts = 0) }
            persistLocked()
        }
        startFlush()
    }

    /** Removes an item that is not being sent; false when there is none or it is on its way. */
    public fun discard(idempotencyKey: String): Boolean =
        synchronized(lock) {
            val current = mutableItems.value.firstOrNull { it.idempotencyKey == idempotencyKey } ?: return false
            if (current.state == OutboxItemState.Sending) return false
            mutableItems.value = mutableItems.value - current
            persistLocked()
            true
        }

    /** Waits for the store to be read back; how many items it brought. 0 without a store. */
    public suspend fun restore(): Int = restored.await()

    /** Forgets every item and removes the store: on sign-out. A send in flight finishes, and its item is not put back. */
    public fun clear() {
        synchronized(lock) {
            generation += 1
            mutableItems.value = emptyList()
            isRestored = true
            if (store != null) enqueueStoreCallLocked { store.remove() }
        }
    }

    private suspend fun readStore(): Int {
        val store = store ?: return 0
        var bytes: ByteArray? = null
        val (generationBefore, reading) = synchronized(lock) { generation to enqueueStoreCallLocked { bytes = store.read() } }
        reading.join()
        val count = synchronized(lock) {
            isRestored = true
            var count = 0
            val read = bytes
            if (generationBefore == generation && read != null) {
                val file = OutboxFile.read(read, inputSerializer)
                if (file != null) {
                    val known = mutableItems.value.map { it.idempotencyKey }.toSet()
                    val kept = file.filter { it.idempotencyKey !in known }
                    mutableItems.value = kept + mutableItems.value
                    count = kept.size
                }
            }
            persistLocked()
            count
        }
        if (mutableItems.value.isNotEmpty()) startFlush()
        return count
    }

    private fun startFlush(): Job =
        synchronized(lock) {
            flushJob ?: scope.launch {
                restored.await()
                try {
                    drain()
                } finally {
                    synchronized(lock) { if (flushJob === coroutineContext[Job]) flushJob = null }
                }
            }.also { flushJob = it }
        }

    private suspend fun drain() {
        while (true) {
            val next = synchronized(lock) {
                val next = mutableItems.value.firstOrNull { it.state == OutboxItemState.Pending }
                if (next == null) {
                    // Under the lock, so an enqueue from now on starts a flush of its own.
                    flushJob = null
                    return
                }
                replaceLocked(next.idempotencyKey) { it.copy(state = OutboxItemState.Sending) }
                persistLocked()
                next
            }
            val key = next.idempotencyKey
            val outcome = try {
                Result.success(send(next.input, key))
            } catch (cancellation: CancellationException) {
                synchronized(lock) {
                    replaceLocked(key) { it.copy(state = OutboxItemState.Pending) }
                    persistLocked()
                }
                throw cancellation
            } catch (failure: Throwable) {
                Result.failure(failure.toMoldaException())
            }
            var sent: Pair<OutboxItem<Input>, Output>? = null
            var failed: Pair<OutboxItem<Input>, MoldaException>? = null
            val stop = synchronized(lock) {
                val current = mutableItems.value.firstOrNull { it.idempotencyKey == key } ?: return@synchronized false
                val attempts = current.attempts + 1
                outcome.fold(
                    onSuccess = { output ->
                        mutableItems.value = mutableItems.value - current
                        persistLocked()
                        sent = current.copy(attempts = attempts) to output
                        false
                    },
                    onFailure = { throwable ->
                        val error = throwable as MoldaException
                        if (isPassing(error) && attempts < maximumAttempts) {
                            replaceLocked(key) { it.copy(state = OutboxItemState.Pending, attempts = attempts, error = error) }
                            persistLocked()
                            true
                        } else {
                            val updated = current.copy(state = OutboxItemState.Failed, attempts = attempts, error = error)
                            replaceLocked(key) { updated }
                            persistLocked()
                            failed = updated to error
                            false
                        }
                    },
                )
            }
            sent?.let { (item, output) -> onSent?.invoke(item, output) }
            failed?.let { (item, error) -> onFailed?.invoke(item, error) }
            if (stop) {
                synchronized(lock) { flushJob = null }
                return
            }
        }
    }

    private fun replaceLocked(key: String, change: (OutboxItem<Input>) -> OutboxItem<Input>) {
        mutableItems.value = mutableItems.value.map { if (it.idempotencyKey == key) change(it) else it }
    }

    /** Writes the items now, after the store call before it; with none, removes the store. */
    private fun persistLocked() {
        val store = store ?: return
        if (!isRestored) return
        val current = mutableItems.value
        val bytes = if (current.isEmpty()) null else OutboxFile.write(current, inputSerializer) ?: return
        val generationNow = generation
        enqueueStoreCallLocked {
            if (synchronized(lock) { generation } != generationNow) return@enqueueStoreCallLocked
            if (bytes != null) store.write(bytes) else store.remove()
        }
    }

    private fun enqueueStoreCallLocked(call: suspend () -> Unit): Job {
        val previous = storeTail
        return scope.launch {
            previous?.join()
            try {
                call()
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (_: Exception) {
                // The outbox works without its store.
            }
        }.also { storeTail = it }
    }

    internal companion object {
        /** A failure a later send can answer differently: no answer, a 5xx, a 408 or a 429. */
        fun isPassing(error: MoldaException): Boolean =
            when (error) {
                is MoldaException.Network -> true
                is ApiException -> error.status == 408 || error.status == 429 || error.status in 500..599
                else -> false
            }
    }
}

/** The outbox's file: `{"format":"molda-outbox","version":1,"items":[…]}`, the same JSON as Swift's. */
internal object OutboxFile {
    const val FORMAT = "molda-outbox"
    const val VERSION = 1

    fun <Input> write(items: List<OutboxItem<Input>>, serializer: KSerializer<Input>): ByteArray? =
        try {
            val written = items.map { item ->
                JsonObject(
                    mapOf(
                        "attempts" to JsonPrimitive(item.attempts),
                        "enqueued_at" to JsonPrimitive(DateTimeFormat.format(item.enqueuedAt)),
                        "idempotency_key" to JsonPrimitive(item.idempotencyKey),
                        "input" to MoldaJson.encodeToJsonElement(serializer, item.input),
                        "state" to JsonPrimitive(
                            if (item.state == OutboxItemState.Failed) "failed" else "pending",
                        ),
                    ),
                )
            }
            val file = JsonObject(
                mapOf("format" to JsonPrimitive(FORMAT), "items" to JsonArray(written), "version" to JsonPrimitive(VERSION)),
            )
            MoldaJson.encodeToString(JsonElement.serializer(), file).encodeToByteArray()
        } catch (_: Exception) {
            null
        }

    /** The items of [bytes], or null when it is not this format and version; an item that no longer decodes is left out. */
    fun <Input> read(bytes: ByteArray, serializer: KSerializer<Input>): List<OutboxItem<Input>>? {
        val file = try {
            MoldaDecodingJson.parseToJsonElement(bytes.decodeToString()) as? JsonObject
        } catch (_: Exception) {
            null
        } ?: return null
        if (file["format"]?.jsonPrimitive?.contentOrNull != FORMAT || file["version"]?.jsonPrimitive?.intOrNull != VERSION) return null
        val items = file["items"] as? JsonArray ?: return null
        return items.mapNotNull { element ->
            try {
                val item = element as JsonObject
                OutboxItem(
                    idempotencyKey = item["idempotency_key"]!!.jsonPrimitive.content,
                    input = MoldaDecodingJson.decodeFromJsonElement(serializer, item["input"]!!),
                    enqueuedAt = DateTimeFormat.parse(item["enqueued_at"]!!.jsonPrimitive.content)!!,
                    state = if (item["state"]?.jsonPrimitive?.contentOrNull == "failed") OutboxItemState.Failed else OutboxItemState.Pending,
                    attempts = item["attempts"]?.jsonPrimitive?.intOrNull ?: 0,
                )
            } catch (_: Exception) {
                null
            }
        }
    }
}
