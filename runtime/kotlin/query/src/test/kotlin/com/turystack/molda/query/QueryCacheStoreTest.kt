package com.turystack.molda.query

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.datetime.Clock
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotNull
import kotlin.test.assertNull

class QueryCacheStoreTest {
    @Test
    fun aFileStoreWritesReadsReplacesAndRemovesItsFile() = runBlocking {
        val directory = Files.createTempDirectory("molda-store-").toFile()
        try {
            val store = FileQueryCacheStore(directory.resolve("nested/cache.json"))
            assertNull(store.read(), "no file is no blob")
            store.remove() // removing what is not there is not an error

            store.write("first".encodeToByteArray())
            store.write("second".encodeToByteArray())
            assertContentEquals("second".encodeToByteArray(), store.read())
            assertEquals(listOf("cache.json"), directory.resolve("nested").list()!!.toList(), "no temporary file is left")

            store.remove()
            assertNull(store.read())
        } finally {
            directory.deleteRecursively()
        }
    }

    @Test
    fun aMemoryStoreHoldsOneBlob() = runBlocking {
        val store = MemoryQueryCacheStore("start".encodeToByteArray())
        assertContentEquals("start".encodeToByteArray(), store.read())
        store.remove()
        assertNull(store.bytes)
    }

    @Test
    fun selectKeepsTheSerializerOfTheAnswerAsFetched() {
        val request = QueryRequest(QueryKey("role", "listRoles"), ListSerializer(String.serializer())) { listOf("admin", "member") }
        val selected = request.select { it.size }
        val codec = assertNotNull(selected.codec)
        assertEquals(JsonArray(listOf(JsonPrimitive("admin"))), codec.encode(listOf("admin")))
        assertEquals(listOf("member"), codec.decode(JsonArray(listOf(JsonPrimitive("member")))))
        // A read without a serializer has nothing to keep.
        assertNull(QueryRequest(QueryKey("health")) { }.codec)
    }

    @Test
    fun aClearDuringTheRestoreWinsAndTheStoreEndsRemoved() = runTest {
        val key = QueryKey("role", "listRoles")
        val store = GatedStore(PersistedCache.write("b", listOf(PersistedRecord(key, Clock.System.now(), JsonPrimitive("user A")))))
        val client = QueryClient(backgroundScope, persistence = QueryPersistence(store, buster = "b") { true })

        val restoring = async { client.restorePersisted() }
        runCurrent()
        assertEquals(true, store.isReading)
        client.clear() // the sign-out lands while the store is read
        store.release.complete(Unit)

        assertEquals(0, restoring.await())
        runCurrent()
        assertEquals(emptyList(), client.inspect().restored)
        val query = client.query(QueryRequest(key, String.serializer()) { "user B" })
        assertNull(query.current.data, "the last session's answer never reaches the next one")
        assertNull(store.bytes)
    }

    @Test
    fun aWriteQueuedDuringTheRestoreOfAnotherBusterIsNotRemovedAfterIt() = runTest {
        val key = QueryKey("role", "listRoles")
        val store = GatedStore(PersistedCache.write("old", listOf(PersistedRecord(key, Clock.System.now(), JsonPrimitive("old build")))))
        val client = QueryClient(backgroundScope, persistence = QueryPersistence(store, buster = "new") { true })

        val restoring = async { client.restorePersisted() }
        runCurrent()
        assertEquals(true, store.isReading)
        // This run's answer lands and is written while the old build's file is still being read.
        client.prefetch(QueryRequest(key, String.serializer()) { "fresh" })
        val persisting = async { client.persistNow() }
        runCurrent()
        assertEquals(1, client.queuedWriteCount)
        store.release.complete(Unit)

        assertEquals(0, restoring.await())
        persisting.await()
        runCurrent()
        val written = assertNotNull(store.bytes, "the fresh write is still there")
        assertEquals(listOf<Any>(JsonPrimitive("fresh")), assertNotNull(PersistedCache.read(written, "new")).map { it.data })
    }

    @Test
    fun aRestoreOfAnotherBusterWithNoWriteSinceRemovesTheStore() = runTest {
        val key = QueryKey("role", "listRoles")
        val store = GatedStore(PersistedCache.write("old", listOf(PersistedRecord(key, Clock.System.now(), JsonPrimitive("old build")))))
        val client = QueryClient(backgroundScope, persistence = QueryPersistence(store, buster = "new") { true })

        val restoring = async { client.restorePersisted() }
        runCurrent()
        store.release.complete(Unit)

        assertEquals(0, restoring.await())
        assertNull(store.bytes)
    }

    @Test
    fun aFileStoreWhoseWriteFailsLeavesNoTemporaryFile() = runBlocking {
        val directory = Files.createTempDirectory("molda-store-").toFile()
        try {
            // The file's place is taken by a directory that is not empty: the move cannot replace it.
            val blocked = directory.resolve("cache.json")
            blocked.mkdirs()
            blocked.resolve("inside").writeText("kept")
            val store = FileQueryCacheStore(blocked)

            assertFailsWith<java.io.IOException> { store.write("new".encodeToByteArray()) }
            assertEquals(listOf("cache.json"), directory.list()!!.toList(), "no temporary file is left")
        } finally {
            directory.deleteRecursively()
        }
    }
}

/** A store whose read waits until [release] completes. */
private class GatedStore(@Volatile var bytes: ByteArray?) : QueryCacheStore {
    @Volatile var isReading = false
    val release = CompletableDeferred<Unit>()

    override suspend fun read(): ByteArray? {
        isReading = true
        release.await()
        return bytes
    }

    override suspend fun write(bytes: ByteArray) {
        this.bytes = bytes
    }

    override suspend fun remove() {
        bytes = null
    }
}
