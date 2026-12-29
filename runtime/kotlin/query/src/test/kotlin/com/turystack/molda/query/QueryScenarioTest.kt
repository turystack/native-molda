package com.turystack.molda.query

import com.turystack.molda.runtime.ApiException
import com.turystack.molda.runtime.MoldaException
import com.turystack.molda.runtime.MoldaJson
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.datetime.Clock
import kotlinx.datetime.Instant
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.api.TestFactory
import java.io.File
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.fail
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds

// The timelines in `molda/conformance/query-scenarios.json` and `query-persistence.json`, which the Swift runtime replays
// too: a disagreement between the two is a failure here or there, named after the scenario.

private fun JsonObject.string(key: String): String? = (this[key] as? JsonPrimitive)?.takeUnless { it is JsonNull }?.content

private fun JsonObject.int(key: String): Int? = string(key)?.toInt()

private fun JsonObject.objectOrNull(key: String): JsonObject? = this[key] as? JsonObject

/** Reads `role/getRole?roleId=1` back into a key: the spelling [QueryKey.description] writes. */
internal fun parseKey(text: String): QueryKey {
    if (text.isEmpty()) return QueryKey(emptyList())
    val parts = text.split("?", limit = 2)
    val parameters = LinkedHashMap<String, MutableList<String>>()
    if (parts.size > 1) {
        for (pair in parts[1].split("&")) {
            val nameAndValue = pair.split("=", limit = 2)
            parameters.getOrPut(nameAndValue[0]) { mutableListOf() } += nameAndValue.getOrElse(1) { "" }
        }
    }
    return QueryKey(parts[0].split("/"), parameters)
}

/** How an error reads in the scenarios: `network`, `decoding`, `<status>` and its code. */
internal fun scenarioText(error: MoldaException?): JsonElement =
    when (error) {
        null -> JsonNull
        is ApiException -> JsonPrimitive("${error.status}" + (error.code?.let { " $it" } ?: ""))
        is MoldaException.Network -> JsonPrimitive("network")
        is MoldaException.Decoding -> JsonPrimitive("decoding")
        else -> JsonPrimitive("validation")
    }

/** A clock on the test's virtual time. */
internal class VirtualClock(private val scope: TestScope, private val start: Instant = Instant.fromEpochMilliseconds(1_795_348_800_000)) : Clock {
    @OptIn(ExperimentalCoroutinesApi::class)
    override fun now(): Instant = start + scope.testScheduler.currentTime.milliseconds
}

private class Outcome(json: JsonObject?) {
    val milliseconds = json?.int("milliseconds") ?: 100
    val error: MoldaException? = when (json?.string("failure")) {
        "network" -> MoldaException.Network(java.io.IOException("offline"))
        "api" -> {
            val status = json.int("status") ?: 500
            ApiException(status, json.string("code"), "HTTP $status", retryAfter = json.int("retryAfterSeconds")?.seconds)
        }
        else -> null
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
private class ScenarioPlayer(private val scenario: JsonObject, private val file: JsonObject, private val test: TestScope) {
    private val name = scenario.string("name")!!
    private val lifecycle = ManualAppLifecycle()
    private val connectivity = ManualConnectivity()
    private val calls = HashMap<String, Int>()
    private var sessionExpiredCount = 0
    private val background: CoroutineScope = test.backgroundScope
    private val store = MemoryQueryCacheStore()
    private var restoredCount = 0

    // `persistence` of the file, a scenario's own replacing what it names; null in query-scenarios.json.
    private val persistence: JsonObject? = file.objectOrNull("persistence")?.let { defaults ->
        JsonObject(defaults + scenario.objectOrNull("persistence").orEmpty())
    }

    // Each client runs in a scope of its own, so a restart drops everything the old one had pending.
    private var clientScope = CoroutineScope(background.coroutineContext + Job(background.coroutineContext[Job]))
    private var client = makeClient()

    private fun makeClient(): QueryClient =
        QueryClient(
            clientScope,
            staleTime = file.objectOrNull("client")!!.int("staleTimeMilliseconds")!!.milliseconds,
            gcTime = file.objectOrNull("client")!!.int("gcTimeMilliseconds")!!.milliseconds,
            appLifecycle = lifecycle,
            connectivity = connectivity,
            sessionExpired = {
                sessionExpiredCount += 1
                if (scenario.string("onSessionExpired") == "clear") clearClient()
            },
            clock = VirtualClock(test),
            persistence = persistence?.let { options ->
                val skipped = options["skip"]?.jsonArray.orEmpty().map { parseKey(it.jsonPrimitive.content) }
                QueryPersistence(
                    store,
                    buster = options.string("buster") ?: "",
                    maxAge = (options.int("maxAgeMilliseconds") ?: 86_400_000).milliseconds,
                    throttle = (options.int("throttleMilliseconds") ?: 1000).milliseconds,
                    shouldPersist = { key -> skipped.none { it.matches(key) } },
                )
            },
        )

    /** The process ends: every observer and write stops, the client goes with all it had pending, a new one starts. */
    private fun restart(restoring: Boolean) {
        observing.values.forEach { it.cancel() }
        performing.values.forEach { it.cancel() }
        observing.clear()
        performing.clear()
        queries.clear()
        infiniteQueries.clear()
        mutations.clear()
        clientScope.coroutineContext[Job]!!.cancel()
        test.runCurrent()
        clientScope = CoroutineScope(background.coroutineContext + Job(background.coroutineContext[Job]))
        client = makeClient()
        if (restoring) restore()
    }

    private fun restore() {
        background.launch { restoredCount = client.restorePersisted() }
        test.runCurrent()
    }
    private val queries = HashMap<String, Query<String>>()
    private val infiniteQueries = HashMap<String, InfiniteQuery<String, String>>()
    private val mutations = HashMap<String, Mutation<String, String>>()
    private val observing = HashMap<String, Job>()
    private val performing = HashMap<String, Job>()

    private fun clearClient(): Unit = client.clear()

    private fun nextCall(key: String): Int = (calls.getOrDefault(key, 0) + 1).also { calls[key] = it }

    private fun outcome(key: String, call: Int): Outcome {
        val outcomes = scenario.objectOrNull("fetches")?.get(key)?.jsonArray.orEmpty()
        return Outcome(outcomes.getOrNull(call - 1)?.jsonObject)
    }

    private fun request(key: String): QueryRequest<String> {
        assertEquals(key, parseKey(key).description, "key $key reads back")
        return QueryRequest(parseKey(key), String.serializer()) {
            val call = nextCall(key)
            val outcome = outcome(key, call)
            delay(outcome.milliseconds.toLong())
            outcome.error?.let { throw it }
            "$key#$call"
        }
    }

    private fun infiniteRequest(key: String, pageCount: Int): InfiniteQueryRequest<String, String> =
        InfiniteQueryRequest(
            parseKey(key),
            fetch = { cursor ->
                val call = nextCall(key)
                val outcome = outcome(key, call)
                delay(outcome.milliseconds.toLong())
                outcome.error?.let { throw it }
                "$key@${cursor ?: "0"}#$call"
            },
            nextCursor = { page ->
                val index = page.substringAfterLast("@").substringBefore("#").toInt()
                if (index + 1 < pageCount) "${index + 1}" else null
            },
            items = { listOf(it) },
            pageSerializer = String.serializer(),
        )

    private fun options(json: JsonObject?): QueryOptions<String> =
        QueryOptions(
            enabled = (json?.get("enabled") as? JsonPrimitive)?.booleanOrNull ?: true,
            staleTime = json?.int("staleTimeMilliseconds")?.milliseconds,
            refetchInterval = json?.int("refetchIntervalMilliseconds")?.milliseconds,
            keepPrevious = (json?.get("keepPrevious") as? JsonPrimitive)?.booleanOrNull ?: false,
            placeholder = json?.string("placeholder"),
            retry = when (json?.string("retry")) {
                "never" -> QueryRetry.Never
                // 1000 ms after each of the first three failures, whatever the error.
                "everyFailure" -> QueryRetry { _, failures -> if (failures <= 3) 1000.milliseconds else null }
                else -> null
            },
            refetchOnForeground = (json?.get("refetchOnForeground") as? JsonPrimitive)?.booleanOrNull ?: true,
        )

    private fun infiniteOptions(json: JsonObject?): QueryOptions<InfinitePages<String>> =
        options(json).let {
            QueryOptions(it.enabled, it.staleTime, it.refetchInterval, retry = it.retry, refetchOnForeground = it.refetchOnForeground)
        }

    fun run() {
        test.runCurrent()
        for (element in scenario["events"]!!.jsonArray) {
            val event = element.jsonObject
            val delta = event.int("at")!! - test.testScheduler.currentTime
            if (delta > 0) test.advanceTimeBy(delta)
            test.runCurrent()
            apply(event)
            test.runCurrent()
            if (event.string("do") == "expect") check(event)
        }
        observing.values.forEach { it.cancel() }
        test.runCurrent()
    }

    private fun apply(event: JsonObject) {
        val observer = event.string("observer")
        when (val action = event.string("do")) {
            "writeStore" -> {
                val bytes = event.string("storeText")?.encodeToByteArray() ?: event.getValue("store").toString().encodeToByteArray()
                background.launch { store.write(bytes) }
            }
            "restart" -> restart(restoring = (event["restore"] as? JsonPrimitive)?.booleanOrNull ?: true)
            "restore" -> restore()
            "persistNow" -> background.launch { client.persistNow() }
            "observe" -> {
                val existing = queries[observer!!]
                event.string("key")?.let { key ->
                    if (existing != null) assertEquals(parseKey(key), existing.request.key, "observer $observer observes again with another key")
                }
                val query = queries.getOrPut(observer) { client.query(request(event.string("key")!!), options(event.objectOrNull("options"))) }
                observing[observer] = background.launch { query.observe() }
            }
            "observeInfinite" -> {
                val query = client.infiniteQuery(infiniteRequest(event.string("key")!!, event.int("pageCount")!!), infiniteOptions(event.objectOrNull("options")))
                infiniteQueries[observer!!] = query
                observing[observer] = background.launch { query.observe() }
            }
            "stop" -> observing.remove(observer!!)!!.cancel()
            "refetch" -> queries.getValue(observer!!).let { query -> background.launch { query.refetch() } }
            "update" -> queries.getValue(observer!!).update(
                request = event.string("key")?.let(::request),
                options = event.objectOrNull("options")?.let(::options),
            )
            "fetchNextPage" -> infiniteQueries.getValue(observer!!).let { query -> background.launch { query.fetchNextPage() } }
            "setData" -> client.setQueryData(parseKey(event.string("key")!!), event.string("data")!!)
            "invalidate" -> client.invalidate(parseKey(event.string("key")!!))
            "cancel" -> client.cancel(parseKey(event.string("key")!!))
            "foreground" -> lifecycle.enteredForeground()
            "reconnect" -> connectivity.reconnected()
            "clear" -> client.clear()
            "mutate" -> mutationFor(event).mutate("input")
            "perform" -> mutationFor(event).let { mutation -> performing[event.string("mutation")!!] = background.launch { runCatching { mutation.perform("input") } } }
            "cancelPerform" -> performing.remove(event.string("mutation")!!)!!.cancel()
            "expect" -> Unit
            else -> fail("Unknown event $action")
        }
    }

    private fun mutationFor(event: JsonObject): Mutation<String, String> {
        val mutationName = event.string("mutation")!!
        val outcome = Outcome(event)
        val optimistic = event.objectOrNull("optimistic")
        val mutation = mutations.getOrPut(mutationName) {
            client.mutation(
                MutationRequest<String, String> {
                    val call = nextCall("mutation:$mutationName")
                    delay(outcome.milliseconds.toLong())
                    outcome.error?.let { throw it }
                    "$mutationName#$call"
                },
                invalidates = event["invalidates"]?.jsonArray.orEmpty().map { parseKey(it.jsonPrimitive.content) },
                onMutate = {
                    if (optimistic == null) return@mutation null
                    val key = parseKey(optimistic.string("key")!!)
                    client.cancel(key)
                    val snapshot = client.snapshot(key)
                    client.setQueryData(key, optimistic.string("data")!!)
                    snapshot
                },
                onError = { _, _, snapshot -> snapshot?.let(client::restore) },
            )
        }
        return mutation
    }

    private fun check(event: JsonObject) {
        val at = "$name at ${event.int("at")}"
        event["store"]?.let { expected ->
            val stored = store.bytes?.let { runCatching { Json.parseToJsonElement(it.decodeToString()) }.getOrElse { JsonPrimitive("unreadable") } } ?: JsonNull
            assertEquals(expected, stored, "store, $at")
        }
        event.int("restoredCount")?.let { assertEquals(it, restoredCount, "restorePersisted(), $at") }
        event["inspect"]?.let { expected ->
            assertEquals(expected.jsonArray.map { it.jsonPrimitive.content }, client.inspect().lines, "inspect(), $at")
        }
        event.objectOrNull("calls")?.forEach { (key, expected) ->
            assertEquals(expected.jsonPrimitive.int, calls.getOrDefault(key, 0), "calls of $key, $at")
        }
        event.objectOrNull("mutationCalls")?.forEach { (key, expected) ->
            assertEquals(expected.jsonPrimitive.int, calls.getOrDefault("mutation:$key", 0), "calls of mutation $key, $at")
        }
        event.int("sessionExpired")?.let { assertEquals(it, sessionExpiredCount, "sessionExpired, $at") }
        event.objectOrNull("observers")?.forEach { (observer, expected) ->
            val query = queries[observer]
            val infinite = infiniteQueries[observer]
            val actual = when {
                // While it observes, the state it publishes; after it stopped, what the cache holds.
                query != null -> (if (observing.containsKey(observer)) query.state.value else query.current).let { state ->
                    mapOf(
                        "status" to JsonPrimitive(state.status.name.lowercase()),
                        "isFetching" to JsonPrimitive(state.isFetching),
                        "isPlaceholder" to JsonPrimitive(state.isPlaceholder),
                        "data" to (state.data?.let(::JsonPrimitive) ?: JsonNull),
                        "error" to scenarioText(state.error),
                    )
                }
                infinite != null -> (if (observing.containsKey(observer)) infinite.state.value else infinite.current).let { state ->
                    mapOf(
                        "status" to JsonPrimitive(state.status.name.lowercase()),
                        "isFetching" to JsonPrimitive(state.isFetching),
                        "isFetchingNextPage" to JsonPrimitive(state.isFetchingNextPage),
                        "hasNextPage" to JsonPrimitive(state.hasNextPage),
                        "pages" to JsonArray(state.pages.map(::JsonPrimitive)),
                        "error" to scenarioText(state.error),
                    )
                }
                else -> fail("No observer $observer, $at")
            }
            compare(expected.jsonObject, actual, "observer $observer, $at")
        }
        event.objectOrNull("cache")?.forEach { (key, expected) ->
            val state = client.getQueryState<String>(parseKey(key))
            if (expected is JsonNull) {
                assertNull(state, "$key is not cached, $at")
            } else {
                assertNotNull(state, "$key is cached, $at")
                compare(
                    expected.jsonObject,
                    mapOf(
                        "status" to JsonPrimitive(state.status.name.lowercase()),
                        "isFetching" to JsonPrimitive(state.isFetching),
                        "data" to (state.data?.let(::JsonPrimitive) ?: JsonNull),
                    ),
                    "cache $key, $at",
                )
            }
        }
        event.objectOrNull("mutations")?.forEach { (mutationName, expected) ->
            val state = mutations[mutationName]?.state?.value ?: fail("No mutation $mutationName, $at")
            compare(
                expected.jsonObject,
                mapOf(
                    "status" to JsonPrimitive(state.status.name.lowercase()),
                    "data" to (state.data?.let(::JsonPrimitive) ?: JsonNull),
                    "error" to scenarioText(state.error),
                ),
                "mutation $mutationName, $at",
            )
        }
    }

    private fun compare(expected: JsonObject, actual: Map<String, JsonElement>, place: String) {
        for ((field, value) in expected) {
            val actualValue = actual[field] ?: fail("No field $field for $place")
            assertEquals(value, actualValue, "$field of $place")
        }
    }
}

class QueryScenarioTest {
    // `molda/conformance`, three levels above this Gradle project, runtime/kotlin/query (Gradle runs the tests in the project directory).
    private fun read(name: String): JsonObject = MoldaJson.parseToJsonElement(File("../../../conformance/$name").readText()).jsonObject

    private fun play(file: JsonObject): List<DynamicTest> =
        file["scenarios"]!!.jsonArray.map { element ->
            val scenario = element.jsonObject
            DynamicTest.dynamicTest(scenario.string("name")!!) {
                runTest { ScenarioPlayer(scenario, file, this).run() }
            }
        }

    @TestFactory
    fun scenarios(): List<DynamicTest> = play(read("query-scenarios.json"))

    @TestFactory
    fun persistenceScenarios(): List<DynamicTest> = play(read("query-persistence.json"))
}
