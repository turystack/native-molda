// InvoiceChannel is a deprecated enum on purpose: its options must still be generated.
@file:Suppress("DEPRECATION")

package com.turystack.molda.e2e

import com.turystack.molda.e2e.edgecases.CreateOrderErrorCode
import com.turystack.molda.e2e.edgecases.EdgeCasesApi
import com.turystack.molda.e2e.edgecases.ListOrdersStatus
import com.turystack.molda.e2e.edgecases.Money
import com.turystack.molda.e2e.edgecases.OrderInput
import com.turystack.molda.e2e.edgecases.OrderStatus
import com.turystack.molda.e2e.edgecases.UploadAttachmentBody
import com.turystack.molda.e2e.edgecases.fromOptionId
import com.turystack.molda.e2e.edgecases.options
import com.turystack.molda.e2e.parity.InvoiceChannel
import com.turystack.molda.e2e.parity.InvoiceStatus
import com.turystack.molda.e2e.petstore.PetstoreApi
import com.turystack.molda.runtime.ClientConfiguration
import com.turystack.molda.runtime.HttpRequest
import com.turystack.molda.runtime.HttpResponse
import com.turystack.molda.runtime.HttpTransport
import com.turystack.molda.runtime.MoldaJson
import com.turystack.molda.runtime.OpenEnum
import com.turystack.molda.runtime.OpenEnumLabel
import com.turystack.molda.runtime.TransferProgress
import com.turystack.molda.runtime.Validation
import com.turystack.molda.runtime.ValidationException
import com.turystack.molda.runtime.ValidationResult
import com.turystack.molda.runtime.byField
import com.turystack.molda.runtime.issues
import com.turystack.molda.runtime.issuesFor
import com.turystack.molda.runtime.label
import com.turystack.molda.runtime.option
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.KSerializer
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.api.TestFactory
import java.io.File
import java.math.BigDecimal
import java.util.Collections
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import com.turystack.molda.e2e.edgecases.Priority as EdgeCasesPriority
import com.turystack.molda.e2e.parity.Priority as ParityPriority
import com.turystack.molda.e2e.parity.fromOptionId as parityFromOptionId
import com.turystack.molda.e2e.parity.options as parityOptions

// Labels, native-ui options, validation by field and file progress, run against the generated clients (edge-cases.yaml
// as edgecases, parity.yaml as parity, petstore.yaml as petstore). The label keys are molda/conformance/labels.json, the
// cases the Swift gate reads too.

/** What a case reads off one generated value. */
private data class Labelled(val labelKey: String, val optionId: String, val optionReadsBack: Boolean, val resolvedLabelKey: String?)

private fun <T : OpenEnum<*>> labelled(serializer: KSerializer<T>, value: JsonElement, fromOptionId: (String) -> T?, resolved: ((T) -> T)? = null): Labelled {
    val decoded = MoldaJson.decodeFromJsonElement(serializer, value)
    return Labelled(decoded.labelKey, decoded.option.id, fromOptionId(decoded.option.id) == decoded, resolved?.invoke(decoded)?.labelKey)
}

private fun labelled(fixture: String, type: String, value: JsonElement): Labelled? =
    when (fixture to type) {
        "EdgeCases" to "OrderStatus" -> labelled(OrderStatus.Serializer, value, { OrderStatus.fromOptionId(it) }) { it.resolved() }
        "EdgeCases" to "Priority" -> labelled(EdgeCasesPriority.Serializer, value, { EdgeCasesPriority.fromOptionId(it) }) { it.resolved() }
        "EdgeCases" to "ListOrdersStatus" -> labelled(ListOrdersStatus.Serializer, value, { ListOrdersStatus.fromOptionId(it) })
        "EdgeCases" to "CreateOrderErrorCode" -> labelled(CreateOrderErrorCode.Serializer, value, { CreateOrderErrorCode.Serializer.fromRaw(it) })
        "Parity" to "InvoiceStatus" -> labelled(InvoiceStatus.Serializer, value, { InvoiceStatus.parityFromOptionId(it) })
        "Parity" to "Priority" -> labelled(ParityPriority.Serializer, value, { ParityPriority.parityFromOptionId(it) })
        else -> null
    }

class LabelConformanceTest {
    // `molda/conformance`, two levels above this Gradle project (Gradle runs the tests in the project directory).
    private val labels: JsonObject = MoldaJson.parseToJsonElement(File("../../conformance/labels.json").readText()).jsonObject

    @TestFactory
    fun labelKeys(): List<DynamicTest> = labels["cases"]!!.jsonArray.map { element ->
        val case = element.jsonObject
        val text = { key: String -> case[key]?.jsonPrimitive?.content }
        DynamicTest.dynamicTest(text("name")!!) {
            val found = assertNotNull(labelled(text("fixture")!!, text("type")!!, case["value"]!!), "no generated type for ${text("fixture")}.${text("type")}")
            assertEquals(text("labelKey"), found.labelKey)
            text("optionId")?.let { optionId ->
                assertEquals(optionId, found.optionId)
                assertTrue(found.optionReadsBack)
            }
            text("resolvedLabelKey")?.let { assertEquals(it, found.resolvedLabelKey) }
        }
    }

    @Test
    fun theNeutralKeyIsTheRuntimes() {
        assertEquals(labels["unknownKey"]!!.jsonPrimitive.content, OpenEnumLabel.UNKNOWN_KEY)
    }
}

class NativeUIOptionTest {
    private val words = mapOf("order.enums.OrderStatus.draft" to "Rascunho", "order.enums.OrderStatus.shipped" to "Enviado", OpenEnumLabel.UNKNOWN_KEY to "Outro")

    @Test
    fun everyKnownValueIsAnOptionInTheDocumentsOrder() {
        assertEquals(listOf("draft", "placed", "shipped"), OrderStatus.options.map { it.id })
        assertEquals(listOf<OrderStatus>(OrderStatus.Draft, OrderStatus.Placed, OrderStatus.Shipped), OrderStatus.options.map { it.value })
        assertEquals(OrderStatus.options.map { it.value.labelKey }, OrderStatus.options.map { it.labelKey })
        assertEquals(listOf("1", "2", "3"), EdgeCasesPriority.options.map { it.id })
        assertEquals(listOf("draft", "paid", "raw", "2fa", "unknown", "a-b", "a_b"), InvoiceStatus.parityOptions.map { it.id })
    }

    @Test
    fun aSelectIsBuiltFromTheAppsWords() {
        val options = OrderStatus.options.map { option -> SelectOption(option.id, option.label { words[it] }) }
        assertEquals(listOf(SelectOption("draft", "Rascunho"), SelectOption("placed", "placed"), SelectOption("shipped", "Enviado")), options)
    }

    @Test
    fun anUnknownValueRendersWithTheNeutralLabel() {
        val returned = MoldaJson.decodeFromString(OrderStatus.Serializer, "\"returned\"")
        val options = OrderStatus.options(including = returned)
        assertEquals(listOf("draft", "placed", "shipped", "returned"), options.map { it.id })
        assertEquals("Outro", options.last().label { words[it] })
        assertEquals("Outro", returned.label { words[it] })
        assertEquals(returned, OrderStatus.fromOptionId("returned"))
        assertNull(EdgeCasesPriority.fromOptionId("two"))
        assertIs<EdgeCasesPriority.Unknown>(EdgeCasesPriority.fromOptionId("9"))
        assertEquals(ParityPriority.ValueMinus1, ParityPriority.parityFromOptionId("-1"))
    }

    @Test
    fun aDeprecatedEnumStillHasItsOptions() {
        assertEquals(listOf("invoice.enums.InvoiceChannel.email", "invoice.enums.InvoiceChannel.paper"), InvoiceChannel.parityOptions.map { it.labelKey })
    }
}

class ValidationByFieldTest {
    private val input = OrderInput(total = Money(BigDecimal("10"), "R$"), lines = emptyList())

    @Test
    fun aStepIsJudgedByItsOwnFields() {
        assertIs<ValidationResult.Success<OrderInput>>(Validation.safeParse(input, only = listOf("lines")))
        assertEquals(listOf("total.currency"), Validation.safeParse(input, only = listOf("total")).issues.map { it.dottedPath })
        assertFailsWith<ValidationException> { Validation.parse(input, only = listOf("total.currency")) }
    }

    @Test
    fun aFieldShowsItsIssuesByMessageKey() {
        val result = Validation.safeParse(input)
        assertEquals(listOf("too_small"), result.issuesFor("total.currency").map { it.messageKey })
        assertTrue(result.issuesFor("total").isEmpty())
        assertEquals(setOf("total.currency"), result.issues.byField.keys)
    }

    @Test
    fun aRequestTheClientRefusesCarriesTheSameKeys() = runTest {
        val server = Recorder { json(201, "{}") }
        val api = EdgeCasesApi(server.configuration(validateRequests = true))
        val refused = assertFailsWith<ValidationException> { api.order.createOrder(input) }
        assertEquals(listOf("too_small"), refused.issues.issuesFor("total.currency").map { it.messageKey })
        assertTrue(server.requests.isEmpty())
    }
}

/**
 * A transport that tells the request's handler the body went up and the answer came down, as [com.turystack.molda.runtime.KtorHttpTransport]
 * does, and answers [body].
 */
class ProgressTransport(private val body: ByteArray, private val contentType: String) : HttpTransport {
    val requests: MutableList<HttpRequest> = Collections.synchronizedList(ArrayList())

    override suspend fun send(request: HttpRequest): HttpResponse {
        requests.add(request)
        val size = request.body?.bytes()?.size?.toLong() ?: 0
        if (size > 0) {
            request.progress?.invoke(TransferProgress(TransferProgress.Direction.Upload, size / 2, size))
            request.progress?.invoke(TransferProgress(TransferProgress.Direction.Upload, size, size))
        }
        request.progress?.invoke(TransferProgress(TransferProgress.Direction.Download, body.size.toLong(), body.size.toLong()))
        return HttpResponse(200, mapOf("content-type" to contentType), body)
    }

    fun configuration(): ClientConfiguration = ClientConfiguration(baseUrl = "https://api.example.com", transport = this)
}

class FileProgressTest {
    @Test
    fun anUploadHandsItsHandlerToTheTransport() = runTest {
        val reports = ArrayList<TransferProgress>()
        val transport = ProgressTransport("""{"attachment_id":"0f8fad5b-d9cb-469f-a165-70867728950e","size_bytes":4}""".encodeToByteArray(), "application/json")
        val api = EdgeCasesApi(transport.configuration())

        val attachment = api.upload.uploadAttachment(UploadAttachmentBody(byteArrayOf(1, 2, 3, 4), "receipt")) { reports.add(it) }

        assertEquals(4L, attachment.sizeBytes)
        val size = transport.requests.last().body!!.bytes().size.toLong()
        assertTrue(size > 4)
        val uploads = reports.filter { it.direction == TransferProgress.Direction.Upload }
        assertEquals(listOf(size / 2, size), uploads.map { it.completedBytes })
        assertEquals(1.0, uploads.last().fractionCompleted)
    }

    @Test
    fun aDownloadIsTheRawBytesAndReportsComingDown() = runTest {
        val file = ByteArray(300) { it.toByte() }
        val reports = ArrayList<TransferProgress>()
        val transport = ProgressTransport(file, "application/octet-stream")
        val api = EdgeCasesApi(transport.configuration())

        val downloaded = api.upload.downloadAttachment("a1", progress = { reports.add(it) })

        assertContentEquals(file, downloaded)
        assertEquals(listOf(TransferProgress(TransferProgress.Direction.Download, 300, 300)), reports)
        assertEquals("/uploads/a1/content", transport.requests.last().path)
    }

    @Test
    fun aBinaryBodyTakesAHandlerAndAJsonCallDoesNot() = runTest {
        val reports = ArrayList<TransferProgress>()
        val transport = ProgressTransport("""{"code":200}""".encodeToByteArray(), "application/json")
        val api = PetstoreApi(transport.configuration())

        api.pet.uploadFile(7, byteArrayOf(9, 9), progress = { reports.add(it) })

        assertEquals(listOf(1L, 2L), reports.filter { it.direction == TransferProgress.Direction.Upload }.map { it.completedBytes })
        // Without a handler the request carries none, and the first handler hears nothing more.
        // (Which operations take `progress` at all, the parity gate holds against the model.)
        val told = reports.size
        api.pet.uploadFile(7, byteArrayOf(9, 9))
        assertNull(transport.requests.last().progress)
        assertEquals(told, reports.size)
    }
}
