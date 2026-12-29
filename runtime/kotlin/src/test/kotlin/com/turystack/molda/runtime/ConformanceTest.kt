package com.turystack.molda.runtime

import kotlinx.datetime.Instant
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.api.TestFactory
import java.io.File
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlin.time.Duration.Companion.milliseconds

// The cases in `molda/conformance`, which the Swift runtime reads too: a disagreement between the two runtimes is a
// failure here or there, named after the case.

// The integer enum of the cases: `1|2|3`.
sealed interface ConformancePriority : OpenEnum<Long> {
    data object Low : ConformancePriority { override val raw: Long = 1; override val labelKey: String = "conformance.enums.ConformancePriority.low" }
    data object Medium : ConformancePriority { override val raw: Long = 2; override val labelKey: String = "conformance.enums.ConformancePriority.medium" }
    data object High : ConformancePriority { override val raw: Long = 3; override val labelKey: String = "conformance.enums.ConformancePriority.high" }
    data class Unknown(override val raw: Long) : ConformancePriority, OpenEnumUnknown<Long>
    object Serializer : IntegerOpenEnumSerializer<ConformancePriority>("ConformancePriority", listOf(Low, Medium, High), ::Unknown)
}

// The case's value at the end of its path: each segment but the last is a nested Validatable.
private class PathValue(private val segments: List<String>, private val rules: JsonObject, private val value: JsonElement) : Validatable {
    override fun validate(context: ValidationContext) {
        if (segments.size > 1) {
            context.nested(PathValue(segments.drop(1), rules, value), at = segments[0])
        } else {
            apply(rules, value, segments[0], context)
        }
    }
}

private fun JsonObject.string(key: String): String? = (this[key] as? JsonPrimitive)?.takeUnless { it is JsonNull }?.content

private fun JsonObject.int(key: String): Int? = string(key)?.toInt()

private fun JsonObject.double(key: String): Double? = string(key)?.toDouble()

private fun JsonObject.long(key: String): Long? = string(key)?.toBigDecimal()?.longValueExact()

private fun apply(rules: JsonObject, value: JsonElement, at: String, context: ValidationContext) {
    when (val type = rules.string("type")) {
        "string" -> context.string(
            (value as JsonPrimitive).content, at,
            minLength = rules.int("minLength"), maxLength = rules.int("maxLength"), pattern = rules.string("pattern"),
            format = rules.string("format")?.let { StringFormat.fromOpenApiName(it) ?: error("No check for format $it") },
        )
        "number" -> context.number(
            (value as JsonPrimitive).content.toDouble(), at,
            minimum = rules.double("minimum"), maximum = rules.double("maximum"),
            exclusiveMinimum = rules.double("exclusiveMinimum"), exclusiveMaximum = rules.double("exclusiveMaximum"),
            multipleOf = rules.double("multipleOf"),
        )
        // JSON, like JavaScript, has no integer type: `1.0` is the integer 1.
        "integer" -> context.integer(
            (value as JsonPrimitive).content.toBigDecimal().longValueExact(), at,
            minimum = rules.long("minimum"), maximum = rules.long("maximum"),
            exclusiveMinimum = rules.long("exclusiveMinimum"), exclusiveMaximum = rules.long("exclusiveMaximum"),
            multipleOf = rules.long("multipleOf"),
        )
        "array" -> {
            val items = rules["items"] as? JsonObject
            val each: (ValidationContext.(item: JsonElement, segment: String) -> Unit)? =
                if (items == null) null else { item, segment -> apply(items, item, segment, this) }
            context.array(
                value.jsonArray, at,
                minItems = rules.int("minItems"), maxItems = rules.int("maxItems"),
                uniqueItems = (rules["uniqueItems"] as? JsonPrimitive)?.booleanOrNull ?: false,
                each = each,
            )
        }
        "enum" -> {
            val values = rules["values"]!!.jsonArray.map { it.jsonPrimitive }
            val raw = value.jsonPrimitive
            if (values.all { it.isString }) {
                assertEquals(PetStatus.Serializer.known.map { it.raw }, values.map { it.content }, "string enum cases are PetStatus's")
                context.openEnum(PetStatus.Serializer.fromRaw(raw.content), at, PetStatus.Serializer.known)
            } else {
                assertEquals(ConformancePriority.Serializer.known.map { it.raw }, values.map { it.content.toLong() }, "integer enum cases are ConformancePriority's")
                context.openEnum(ConformancePriority.Serializer.fromRaw(raw.content.toLong()), at, ConformancePriority.Serializer.known)
            }
        }
        else -> error("Unknown rule type $type")
    }
}

class ConformanceTest {
    // `molda/conformance`, two levels above this Gradle project (Gradle runs the tests in the project directory).
    private val directory = File("../../conformance")

    private val now = DateTimeFormat.parse("2026-11-22T12:00:00.000Z")!!

    private fun load(file: String): JsonObject = MoldaJson.parseToJsonElement(File(directory, file).readText()).jsonObject

    private fun cases(file: String, key: String = "cases"): List<JsonObject> = load(file)[key]!!.jsonArray.map { it.jsonObject }

    private fun List<JsonObject>.tests(body: (JsonObject) -> Unit): List<DynamicTest> =
        map { case -> DynamicTest.dynamicTest(case.string("name")!!) { body(case) } }

    @TestFactory
    fun validation(): List<DynamicTest> = cases("validation.json").tests { case ->
        val name = case.string("name")
        val path = case["path"]!!.jsonArray.map { it.jsonPrimitive.content }
        val found = Validation.safeParse(PathValue(path, case["rules"]!!.jsonObject, case["value"]!!)).let {
            if (it is ValidationResult.Failure) it.issues else emptyList()
        }
        val expected = case["issues"]!!.jsonArray.map { element ->
            val issue = element.jsonObject
            ValidationIssue(
                issue["path"]!!.jsonArray.map { it.jsonPrimitive.content },
                issue.string("code")!!,
                issue["params"]!!.jsonObject.mapValues { it.value.jsonPrimitive.content },
            )
        }
        assertEquals(expected, found, "$name")
    }

    @TestFactory
    fun query(): List<DynamicTest> = cases("query.json").tests { case ->
        val query = buildQuery {
            for (parameter in case["parameters"]!!.jsonArray.map { it.jsonObject }) {
                val name = parameter.string("name")!!
                if ((parameter["absent"] as? JsonPrimitive)?.booleanOrNull == true) {
                    addIfNotNull(name, null)
                    continue
                }
                val type = parameter.string("type")
                when (val value = parameter["value"] ?: JsonNull) {
                    is JsonNull -> add(name, null)
                    is JsonArray -> add(name, value.map { typed(it.jsonPrimitive, type) })
                    else -> add(name, typed(value.jsonPrimitive, type))
                }
            }
        }
        assertEquals(case.string("query"), UrlEncoding.queryString(query), case.string("name"))
    }

    @TestFactory
    fun formUrlEncoded(): List<DynamicTest> = cases("form.json", "form").tests { case ->
        val form = FormUrlEncodedBody()
        for (field in case["fields"]!!.jsonArray.map { it.jsonObject }) handOver(field, form::append)
        val body = form.body()
        assertEquals(case.string("body"), body.bytes().decodeToString(), case.string("name"))
        assertEquals(load("form.json")["contentType"]!!.jsonObject.string("form"), body.contentType, "${case.string("name")}: content type")
    }

    @TestFactory
    fun multipart(): List<DynamicTest> = cases("form.json", "multipart").tests { case ->
        val form = MultipartFormData(case.string("boundary")!!)
        for (part in case["parts"]!!.jsonArray.map { it.jsonObject }) handOver(part, form::append)
        val body = form.body()
        assertEquals(case.string("body"), body.bytes().decodeToString(), case.string("name"))
        assertEquals(load("form.json")["contentType"]!!.jsonObject.string("multipart"), body.contentType, "${case.string("name")}: content type")
    }

    // A form field as generated code hands it over: absent and null are both null, a list one value per element.
    private fun handOver(field: JsonObject, append: (String, Any?) -> Unit) {
        val name = field.string("name")!!
        if ((field["absent"] as? JsonPrimitive)?.booleanOrNull == true) return append(name, null)
        val type = field.string("type")
        when (val value = field["value"] ?: JsonNull) {
            is JsonNull -> append(name, null)
            is JsonArray -> append(name, value.map { typed(it.jsonPrimitive, type) })
            else -> append(name, typed(value.jsonPrimitive, type))
        }
    }

    // The value as generated code would hand it over: as its Kotlin type.
    private fun typed(value: JsonPrimitive, type: String?): Any =
        when (type) {
            "integer" -> value.content.toBigDecimal().longValueExact()
            "number" -> value.content.toDouble()
            "boolean" -> value.content.toBooleanStrict()
            "date-time" -> DateTimeFormat.parse(value.content)!!
            "decimal" -> java.math.BigDecimal(value.content)
            "bytes" -> bytes(value.content)
            else -> value.content
        }

    // The bytes a case writes in hex: `00ff10`.
    private fun bytes(hex: String): ByteArray = hex.chunked(2).map { it.toInt(16).toByte() }.toByteArray()

    @TestFactory
    fun bytesJson(): List<DynamicTest> = cases("bytes.json", "json").tests { case ->
        val data = bytes(case.string("hex")!!)
        assertEquals(case.string("json"), MoldaJson.encodeToString(Base64ByteArraySerializer, data), case.string("name"))
        assertContentEquals(data, MoldaJson.decodeFromString(Base64ByteArraySerializer, case.string("json")!!), case.string("name"))
    }

    @TestFactory
    fun bytesInvalid(): List<DynamicTest> = cases("bytes.json", "invalid").tests { case ->
        assertFailsWith<SerializationException>(case.string("name")) {
            MoldaJson.decodeFromString(Base64ByteArraySerializer, case.string("json")!!)
        }
    }

    @TestFactory
    fun dateTimeParse(): List<DynamicTest> = cases("datetime.json", "parse").tests { case ->
        val parsed = DateTimeFormat.parse(case.string("text")!!)
        if ((case["error"] as? JsonPrimitive)?.booleanOrNull == true) {
            assertNull(parsed, "${case.string("name")}: ${case.string("text")} must not parse")
            assertNull(runCatching { MoldaJson.decodeFromString(InstantSerializer, JsonPrimitive(case.string("text")).toString()) }.getOrNull(), "${case.string("name")}: serializer")
        } else {
            assertEquals(case.long("epochMilliseconds"), parsed?.toEpochMilliseconds(), case.string("name"))
        }
    }

    @TestFactory
    fun dateTimeWrite(): List<DynamicTest> = cases("datetime.json", "write").tests { case ->
        val instant = Instant.fromEpochMilliseconds(case.long("epochMilliseconds")!!)
        assertEquals(case.string("text"), DateTimeFormat.format(instant), case.string("name"))
        assertEquals("\"${case.string("text")}\"", MoldaJson.encodeToString(InstantSerializer, instant), "${case.string("name")}: serializer")
    }

    @TestFactory
    fun dateTimeNormalize(): List<DynamicTest> = cases("datetime.json", "normalize").tests { case ->
        assertEquals(case.string("written"), DateTimeFormat.parse(case.string("text")!!)?.let(DateTimeFormat::format), case.string("name"))
    }

    @TestFactory
    fun errorBody(): List<DynamicTest> = cases("error-body.json").tests { case ->
        val name = case.string("name")
        val headers = case["headers"]!!.jsonObject.mapValues { it.value.jsonPrimitive.content }
        val error = ErrorBody.exception(HttpResponse(case.int("status")!!, headers, case.string("body")!!.encodeToByteArray()), now)
        val expected = case["error"]!!.jsonObject
        assertEquals(expected.int("status"), error.status, "$name: status")
        assertEquals(expected.string("code"), error.code, "$name: code")
        assertEquals(expected.string("message"), error.message, "$name: message")
        val fieldErrors = expected["fieldErrors"]!!.jsonArray.map { element ->
            val fieldError = element.jsonObject
            FieldError(fieldError.string("path")!!, fieldError.string("code")!!, fieldError.string("message")!!)
        }
        assertEquals(fieldErrors, error.fieldErrors, "$name: fieldErrors")
        assertEquals(expected["metadata"]!!.jsonObject.toMap(), error.metadata, "$name: metadata")
        assertEquals(expected.double("retryAfterSeconds")?.let { (it * 1000).toLong().milliseconds }, error.retryAfter, "$name: retryAfter")
        assertEquals((expected["isUnexpected"] as JsonPrimitive).booleanOrNull, error.isUnexpected, "$name: isUnexpected")
    }

    @TestFactory
    fun retry(): List<DynamicTest> = cases("retry.json").tests { case ->
        val name = case.string("name")
        val method = HttpMethod.entries.first { it.value == case.string("method") }
        val idempotent = (case["idempotent"] as? JsonPrimitive)?.booleanOrNull
        val request = HttpRequest(method, "/", isIdempotent = idempotent ?: method.isIdempotent)
        val outcome = case["outcome"]!!.jsonObject
        val retryOutcome = when (outcome.string("kind")) {
            "networkFailure" -> RetryMiddleware.Outcome.NetworkFailure
            "cancelled" -> RetryMiddleware.Outcome.Cancelled
            else -> RetryMiddleware.Outcome.Response(
                HttpResponse(outcome.int("status")!!, outcome.string("retryAfter")?.let { mapOf("retry-after" to it) } ?: emptyMap()),
            )
        }
        val wait = RetryMiddleware().retryWait(request, retryOutcome, case.int("attempt")!!, now)
        assertEquals((case["retry"] as JsonPrimitive).booleanOrNull, wait != null, "$name: retry")
        assertEquals(case.long("waitMilliseconds")?.milliseconds, wait, "$name: wait")
    }

    @TestFactory
    fun messages(): List<DynamicTest> = cases("messages.json").tests { case ->
        val issue = case["issue"]!!.jsonObject
        val params = issue["params"]!!.jsonObject.mapValues { it.value.jsonPrimitive.content }
        assertEquals(case.string("messageKey"), ValidationIssue(listOf("value"), issue.string("code")!!, params).messageKey, case.string("name"))
    }

    private val fieldIssues: List<ValidationIssue>
        get() = load("fields.json")["issues"]!!.jsonArray.map { element ->
            val issue = element.jsonObject
            ValidationIssue(issue["path"]!!.jsonArray.map { it.jsonPrimitive.content }, issue.string("code")!!)
        }

    private fun JsonElement.paths(): List<List<String>> = jsonArray.map { path -> path.jsonArray.map { it.jsonPrimitive.content } }

    @TestFactory
    fun fieldsOnly(): List<DynamicTest> = cases("fields.json", "only").tests { case ->
        val only = case["only"]!!.jsonArray.map { it.jsonPrimitive.content }
        assertEquals(case["kept"]!!.paths(), fieldIssues.only(only).map { it.path }, case.string("name"))
    }

    @TestFactory
    fun fieldsFor(): List<DynamicTest> = cases("fields.json", "for").tests { case ->
        assertEquals(case["issues"]!!.paths(), fieldIssues.issuesFor(case.string("path")!!).map { it.path }, case.string("name"))
    }

    @TestFactory
    fun fieldsByField(): List<DynamicTest> = listOf(
        DynamicTest.dynamicTest("byField") {
            val expected = load("fields.json")["byField"]!!.jsonObject.mapValues { it.value.jsonPrimitive.content.toInt() }
            assertEquals(expected, fieldIssues.byField.mapValues { it.value.size })
        },
    )
}
