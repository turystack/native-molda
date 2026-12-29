package com.turystack.molda.query

import com.turystack.molda.runtime.DateTimeFormat
import com.turystack.molda.runtime.MoldaDecodingJson
import com.turystack.molda.runtime.MoldaJson
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.datetime.Instant
import kotlinx.serialization.KSerializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import java.io.File
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import kotlin.time.Duration
import kotlin.time.Duration.Companion.hours
import kotlin.time.Duration.Companion.seconds

/**
 * Where a persisting [QueryClient] keeps its answers: one blob, read once at start, written whole. Swift's
 * `QueryCacheStore` has the same three calls. A store that throws is ignored: the cache keeps working without it.
 */
public interface QueryCacheStore {
    /** The blob, or null when there is none. */
    public suspend fun read(): ByteArray?

    public suspend fun write(bytes: ByteArray)

    public suspend fun remove()
}

/**
 * The default store: one file, written to a sibling temporary file and moved over it, on [Dispatchers.IO]; a write that
 * fails deletes its temporary file. On Android,
 * a file of the app's own: `FileQueryCacheStore(File(context.noBackupFilesDir, "molda-query-cache.json"))`.
 */
public class FileQueryCacheStore(public val file: File) : QueryCacheStore {
    override suspend fun read(): ByteArray? = withContext(Dispatchers.IO) { if (file.isFile) file.readBytes() else null }

    override suspend fun write(bytes: ByteArray): Unit =
        withContext(Dispatchers.IO) {
            val directory = file.absoluteFile.parentFile
            directory.mkdirs()
            // A temporary file of its own per write, so two writers never share one; gone whatever happens to the write.
            val temporary = File.createTempFile("${file.name}.", ".writing", directory)
            try {
                temporary.writeBytes(bytes)
                try {
                    Files.move(temporary.toPath(), file.toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
                } catch (unsupported: AtomicMoveNotSupportedException) {
                    Files.move(temporary.toPath(), file.toPath(), StandardCopyOption.REPLACE_EXISTING)
                }
            } finally {
                Files.deleteIfExists(temporary.toPath())
            }
        }

    override suspend fun remove(): Unit = withContext(Dispatchers.IO) { Files.deleteIfExists(file.toPath()) }
}

/** A store in memory: for tests and previews. [bytes] is what it holds. */
public class MemoryQueryCacheStore(initial: ByteArray? = null) : QueryCacheStore {
    @Volatile public var bytes: ByteArray? = initial?.copyOf()
        private set

    override suspend fun read(): ByteArray? = bytes?.copyOf()

    override suspend fun write(bytes: ByteArray) {
        this.bytes = bytes.copyOf()
    }

    override suspend fun remove() {
        bytes = null
    }
}

/**
 * How a [QueryClient] keeps its answers across launches (ARCHITECTURE.md, "Offline persistence"): in [store], under
 * [buster] (the app's build or schema: a store written under another one is dropped whole), each answer for [maxAge]
 * after it came, written [throttle] after a change. [shouldPersist] names the keys that go to disk and has no default:
 * an answer on disk outlives the session, so writing a profile or any other personal read is a choice the app makes in
 * its own code (`{ key -> key.path.first() == "order" }`).
 */
public class QueryPersistence(
    public val store: QueryCacheStore,
    public val buster: String,
    public val maxAge: Duration = 24.hours,
    public val throttle: Duration = 1.seconds,
    public val shouldPersist: (QueryKey) -> Boolean,
)

/** How an entry's answer is written to and read from the store. */
internal class QueryCodec(
    val encode: (Any?) -> JsonElement?,
    val decode: (JsonElement) -> Any?,
) {
    companion object {
        fun <Value> of(serializer: KSerializer<Value>): QueryCodec =
            QueryCodec(
                encode = { value ->
                    @Suppress("UNCHECKED_CAST")
                    runCatching { MoldaJson.encodeToJsonElement(serializer, value as Value) }.getOrNull()
                },
                decode = { element -> MoldaDecodingJson.decodeFromJsonElement(serializer, element) },
            )

        /** The loaded pages of a paged read: `{"pages":[…],"cursors":[…]}`. */
        fun <Page> pages(serializer: KSerializer<Page>): QueryCodec =
            QueryCodec(
                encode = { value ->
                    @Suppress("UNCHECKED_CAST")
                    val loaded = value as? InfinitePages<Page>
                    loaded?.let {
                        runCatching {
                            JsonObject(
                                mapOf(
                                    "pages" to JsonArray(it.pages.map { page -> MoldaJson.encodeToJsonElement(serializer, page) }),
                                    "cursors" to JsonArray(it.cursors.map { cursor -> cursor?.let(::JsonPrimitive) ?: JsonNull }),
                                ),
                            )
                        }.getOrNull()
                    }
                },
                decode = { element ->
                    val fields = element as JsonObject
                    val pages = (fields.getValue("pages") as JsonArray).map { MoldaDecodingJson.decodeFromJsonElement(serializer, it) }
                    val cursors = (fields.getValue("cursors") as JsonArray).map { (it as? JsonPrimitive)?.contentOrNull }
                    require(pages.size == cursors.size) { "pages and cursors differ in length" }
                    InfinitePages(pages, cursors)
                },
            )
    }
}

/** One answer as the store keeps it. */
internal class PersistedRecord(val key: QueryKey, val dataUpdatedAt: Instant, val data: JsonElement)

/** The store's format: `{"format":"molda-query-cache","version":1,"buster":"…","entries":[…]}`, the same on Swift. */
internal object PersistedCache {
    const val FORMAT = "molda-query-cache"
    const val VERSION = 1

    fun write(buster: String, records: List<PersistedRecord>): ByteArray {
        val entries = records.sortedBy { it.key.description }.map { record ->
            JsonObject(
                mapOf(
                    "path" to JsonArray(record.key.path.map(::JsonPrimitive)),
                    "parameters" to JsonObject(
                        record.key.parameters.toSortedMap().mapValues { (_, texts) -> JsonArray(texts.map(::JsonPrimitive)) },
                    ),
                    "dataUpdatedAt" to JsonPrimitive(DateTimeFormat.format(record.dataUpdatedAt)),
                    "data" to record.data,
                ),
            )
        }
        val cache = JsonObject(
            mapOf(
                "format" to JsonPrimitive(FORMAT),
                "version" to JsonPrimitive(VERSION),
                "buster" to JsonPrimitive(buster),
                "entries" to JsonArray(entries),
            ),
        )
        return cache.toString().encodeToByteArray()
    }

    /** The records of [bytes], or null when it is not this format, version and [buster] (or not readable at all). */
    fun read(bytes: ByteArray, buster: String): List<PersistedRecord>? =
        runCatching {
            val cache = Json.parseToJsonElement(bytes.decodeToString()) as JsonObject
            val matches = (cache["format"] as? JsonPrimitive)?.contentOrNull == FORMAT &&
                (cache["version"] as? JsonPrimitive)?.intOrNull == VERSION &&
                (cache["buster"] as? JsonPrimitive)?.contentOrNull == buster
            if (!matches) return null
            (cache.getValue("entries") as JsonArray).map { element ->
                val entry = element as JsonObject
                val path = (entry.getValue("path") as JsonArray).map { (it as JsonPrimitive).content }
                val parameters = (entry.getValue("parameters") as JsonObject).mapValues { (_, texts) ->
                    (texts as JsonArray).map { (it as JsonPrimitive).content }
                }
                val updatedAt = DateTimeFormat.parse((entry.getValue("dataUpdatedAt") as JsonPrimitive).content)
                    ?: error("dataUpdatedAt is not a date-time")
                PersistedRecord(QueryKey(path, parameters), updatedAt, entry.getValue("data"))
            }
        }.getOrNull()
}

/**
 * A read-only picture of a [QueryClient]'s cache, for debug tooling: [QueryClient.inspect]. [lines] is the text Swift's
 * `QueryCacheInspection` writes alike.
 */
public data class QueryCacheInspection(
    /** Every entry, sorted by key description. */
    val entries: List<QueryEntryInspection>,
    /** Every restored record still waiting for its request, sorted the same way. */
    val restored: List<RestoredQueryInspection>,
) {
    /** `role/listRoles success observers=1 fresh persisted`, then `role/getRole?roleId=1 restored`. */
    val lines: List<String>
        get() = entries.map { it.line } + restored.map { "${it.key.description} restored" }
}

/** One entry of [QueryCacheInspection]. */
public data class QueryEntryInspection(
    val key: QueryKey,
    val status: QueryStatus,
    /** How many observers watch it now. */
    val observers: Int,
    val isFetching: Boolean,
    val hasData: Boolean,
    val dataUpdatedAt: Instant?,
    /** Stale for one of its observers (by its own `staleTime`), or by the client's when none watches. */
    val isStale: Boolean,
    val isInvalidated: Boolean,
    /** The next write of the store keeps it. */
    val isPersisted: Boolean,
    val error: com.turystack.molda.runtime.MoldaException?,
) {
    /** `role/listRoles success observers=1 fresh`, then ` fetching` and ` persisted` when they hold. */
    val line: String
        get() = buildString {
            append("${key.description} ${status.name.lowercase()} observers=$observers ${if (isStale) "stale" else "fresh"}")
            if (isFetching) append(" fetching")
            if (isPersisted) append(" persisted")
        }
}

/** A restored record that no request has met yet. */
public data class RestoredQueryInspection(val key: QueryKey, val dataUpdatedAt: Instant)
