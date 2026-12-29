package com.turystack.molda.runtime

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestFactory
import java.io.File
import java.io.IOException
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertSame
import kotlin.test.fail
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.TestTimeSource

// `molda/conformance/logging.json`, which the Swift runtime reads too (LoggingTests.swift).

private fun JsonObject.text(key: String): String? = (this[key] as? JsonPrimitive)?.takeUnless { it is JsonNull }?.content

private fun JsonObject.flag(key: String): Boolean = (this[key] as? JsonPrimitive)?.boolean ?: false

private fun JsonObject.textMap(key: String): Map<String, String> =
    (this[key] as? JsonObject)?.mapValues { (_, value) -> value.jsonPrimitive.content }.orEmpty()

/** A logged body read back as JSON, to compare it whatever the key order. */
private fun json(text: String?): JsonElement? = text?.let { Json.parseToJsonElement(it) }

class LoggingTest {
    // `molda/conformance`, two levels above this Gradle project (Gradle runs the tests in the project directory).
    private val file = MoldaJson.parseToJsonElement(File("../../conformance/logging.json").readText()).jsonObject

    @TestFactory
    fun sensitiveKeys(): List<DynamicTest> =
        file.getValue("keys").jsonArray.map { element ->
            val case = element.jsonObject
            DynamicTest.dynamicTest(case.text("key")!!) {
                val extra = case["extra"]?.jsonArray.orEmpty().map { it.jsonPrimitive.content }.toSet()
                assertEquals(case.flag("request"), LogRedaction.isSensitive(case.text("key")!!, LogRedaction.Side.Request, extra))
                assertEquals(case.flag("response"), LogRedaction.isSensitive(case.text("key")!!, LogRedaction.Side.Response, extra))
            }
        }

    @TestFactory
    fun redactedTexts(): List<DynamicTest> =
        file.getValue("texts").jsonArray.map { element ->
            val case = element.jsonObject
            DynamicTest.dynamicTest(case.text("text")!!) {
                assertEquals(case.text("redacted"), LogRedaction.redactText(case.text("text")!!))
            }
        }

    @TestFactory
    fun records(): List<DynamicTest> =
        file.getValue("cases").jsonArray.map { element ->
            val case = element.jsonObject
            DynamicTest.dynamicTest(case.text("name")!!) { runTest { record(case) } }
        }

    private suspend fun record(case: JsonObject) {
        val options = case.getValue("options").jsonObject
        val timeSource = TestTimeSource()
        val records = mutableListOf<HttpLogRecord>()
        val middleware = LoggingMiddleware(
            includeHeaders = options.flag("includeHeaders"),
            includeBodies = options.flag("includeBodies"),
            redactedKeys = options["redactedKeys"]?.jsonArray.orEmpty().map { it.jsonPrimitive.content }.toSet(),
            timeSource = timeSource,
        ) { records += it }
        val given = case.getValue("request").jsonObject
        val body: HttpBody? = given["body"]?.let { HttpBody.Json(it) }
            ?: given.text("bodyText")?.let { HttpBody.Bytes(it.encodeToByteArray(), given.text("bodyContentType")!!) }
        val request = HttpRequest(
            method = HttpMethod.entries.first { it.value == given.text("method") },
            path = given.text("path")!!,
            pathTemplate = given.text("pathTemplate"),
            query = given["query"]?.jsonArray.orEmpty().map { QueryItem(it.jsonObject.text("name")!!, it.jsonObject.text("value")) },
            headers = given.textMap("headers"),
            body = body,
        )
        val answer = case["answer"] as? JsonObject
        val failure = case.text("failure")
        val duration = case.getValue("durationMilliseconds").jsonPrimitive.int.milliseconds
        try {
            middleware.intercept(request) {
                timeSource += duration
                when (failure) {
                    "network" -> throw MoldaException.Network(IOException("offline"))
                    "cancelled" -> throw CancellationException("cancelled")
                }
                val bytes = answer?.get("body")?.toString()?.encodeToByteArray() ?: answer?.text("bodyText")?.encodeToByteArray() ?: ByteArray(0)
                HttpResponse(answer!!.getValue("status").jsonPrimitive.int, answer.textMap("headers"), bytes)
            }
            assertEquals(null, failure, "the failure passes on")
        } catch (cancellation: CancellationException) {
            assertEquals("cancelled", failure)
        } catch (network: MoldaException.Network) {
            assertEquals("network", failure)
        }

        assertEquals(1, records.size)
        val record = records.single()
        val expected = case.getValue("record").jsonObject
        assertEquals(expected.text("method"), record.method)
        assertEquals(expected.text("path"), record.path)
        assertEquals(expected.text("status")?.toInt(), record.status)
        assertEquals(expected.text("outcome"), record.outcome.name.replaceFirstChar { it.lowercase() })
        assertEquals(expected.getValue("durationMilliseconds").jsonPrimitive.int.milliseconds, record.duration)
        assertEquals(expected.text("requestId"), record.requestId)
        assertEquals(expected.textMap("requestHeaders"), record.requestHeaders)
        assertEquals(expected.textMap("responseHeaders"), record.responseHeaders)
        expected["requestBodyJson"]?.let { assertEquals(it, json(record.requestBody)) }
            ?: assertEquals(expected.text("requestBodyText"), record.requestBody)
        expected["responseBodyJson"]?.let { assertEquals(it, json(record.responseBody)) }
            ?: assertEquals(expected.text("responseBodyText"), record.responseBody)
        assertEquals(expected.text("line"), record.line)
    }

    @Test
    fun passesTheAnswerOnUnchanged() = runTest {
        val middleware = LoggingMiddleware(includeBodies = true) { }
        val answer = HttpResponse(201, mapOf("content-type" to "application/json"), """{"password":"kept"}""".encodeToByteArray())
        val response = middleware.intercept(HttpRequest(HttpMethod.Post, "/x")) { answer }
        assertSame(answer, response)
        assertNotNull(response.body)
        if (response.body.decodeToString() != """{"password":"kept"}""") fail("the body changed")
    }
}
