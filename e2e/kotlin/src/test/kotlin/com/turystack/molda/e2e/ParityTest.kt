package com.turystack.molda.e2e

import com.turystack.molda.e2e.parity.CreateInvoiceErrorCode
import com.turystack.molda.e2e.parity.Event
import com.turystack.molda.e2e.parity.EventNote
import com.turystack.molda.e2e.parity.EventVariant1
import com.turystack.molda.e2e.parity.EventVariant1Type
import com.turystack.molda.e2e.parity.EventVariant2
import com.turystack.molda.e2e.parity.EventVariant2Type
import com.turystack.molda.e2e.parity.Invoice
import com.turystack.molda.e2e.parity.InvoiceRequest
import com.turystack.molda.e2e.parity.InvoiceStatus
import com.turystack.molda.e2e.parity.ParityApi
import com.turystack.molda.e2e.parity.Priority
import com.turystack.molda.e2e.parity.SignInBody
import com.turystack.molda.e2e.parity.UploadReceiptBody
import com.turystack.molda.e2e.parity.UploadReceiptBodyMetadata
import com.turystack.molda.runtime.ApiException
import com.turystack.molda.runtime.HttpBody
import com.turystack.molda.runtime.MoldaJson
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import java.math.BigDecimal
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertIs
import kotlin.test.assertSame
import kotlin.test.assertTrue

// The same scenarios as e2e/swift/.../ParityTests.swift, on the same fixture (fixtures/parity.yaml): both platforms
// must send and read the same bytes.
class ParityTest {
    private val invoiceText = """{"invoice_id":"0f8fad5b-d9cb-469f-a165-70867728950e","amount":"19.90","assignee":null}"""

    @Test
    fun aRequiredNullIsWrittenTheDefaultIsSentAndADecimalStringKeepsItsForm() = runTest {
        val server = Recorder { json(201, invoiceText) }
        val api = ParityApi(server.configuration())

        val invoice = api.invoice.createInvoice(InvoiceRequest(amount = BigDecimal("19.90"), assignee = null))

        assertEquals(
            buildJsonObject {
                put("amount", JsonPrimitive("19.9"))
                put("assignee", JsonNull)
                put("currency", JsonPrimitive("BRL"))
            },
            MoldaJson.parseToJsonElement(server.last.bodyText!!),
        )
        assertEquals(0, BigDecimal("19.9").compareTo(invoice.amount))
        assertEquals("BRL", invoice.currency, "the default applies when the key is missing")
        assertEquals(UUID.fromString("0f8fad5b-d9cb-469f-a165-70867728950e"), invoice.invoiceId)
        assertEquals(
            MoldaJson.parseToJsonElement("""{"amount":"19.9","assignee":null,"currency":"BRL","invoice_id":"0f8fad5b-d9cb-469f-a165-70867728950e"}"""),
            MoldaJson.parseToJsonElement(MoldaJson.encodeToString(Invoice.serializer(), invoice)),
        )
    }

    @Test
    fun everyTwoHundredIsAnAnswerAndAThreeHundredIsNot() = runTest {
        for (status in listOf(200, 201, 202)) {
            val api = ParityApi(Recorder { json(status, invoiceText) }.configuration())
            val invoice = api.invoice.createInvoice(InvoiceRequest(amount = BigDecimal.ONE, assignee = null))
            assertEquals(0, BigDecimal("19.9").compareTo(invoice.amount), "status $status")
        }

        val redirect = ParityApi(Recorder { empty(303) }.configuration())
        val failure = assertFailsWith<ApiException> { redirect.invoice.createInvoice(InvoiceRequest(amount = BigDecimal.ONE, assignee = null)) }
        assertEquals(303, failure.status)
    }

    @Test
    fun anInlineVariantIsPickedByItsOwnDiscriminatorValue() = runTest {
        val server = Recorder {
            json(200, """[{"type":"created","invoice_id":"i-1"},{"type":"refunded","amount":"1.50"},{"type":"EventNote","text":"hi"},{"type":"voided"}]""")
        }
        val api = ParityApi(server.configuration())

        val events = api.event.listEvents(above = BigDecimal("0.10"), priority = Priority.ValueMinus1)

        assertEquals("https://api.example.com/events?above=0.1&priority=-1", server.last.url)
        assertEquals(4, events.size)
        assertEquals(Event.Variant1(EventVariant1(type = EventVariant1Type.Created, invoiceId = "i-1")), events[0])
        val refunded = assertIs<Event.Variant2>(events[1]).value
        assertSame(EventVariant2Type.Refunded, refunded.type)
        assertEquals(0, BigDecimal("1.5").compareTo(refunded.amount))
        assertEquals(Event.Note(EventNote(type = "EventNote", text = "hi")), events[2])
        assertEquals(Event.Unknown(buildJsonObject { put("type", JsonPrimitive("voided")) }), events[3])
    }

    @Test
    fun enumCasesTakeTheModelNames() = runTest {
        assertEquals(
            listOf(
                InvoiceStatus.Draft, InvoiceStatus.Paid, InvoiceStatus.RawValueValue, InvoiceStatus.Value2fa,
                InvoiceStatus.UnknownValue, InvoiceStatus.AB, InvoiceStatus.AB7,
            ).map { it.raw },
            listOf("draft", "paid", "raw", "2fa", "unknown", "a-b", "a_b"),
        )
        assertEquals(listOf(1L, 2L, -1L), listOf(Priority.Value1, Priority.Value2, Priority.ValueMinus1).map { it.raw })

        val api = ParityApi(Recorder { json(422, """{"code":"unknown","message":"No"}""") }.configuration())
        val failure = assertFailsWith<ApiException> { api.invoice.createInvoice(InvoiceRequest(amount = BigDecimal.ONE, assignee = null)) }
        assertSame(CreateInvoiceErrorCode.UnknownValue, CreateInvoiceErrorCode.of(failure))
    }

    @Test
    fun aMultipartBodyHasAFileTextsAListADecimalAnEnumAndAJsonPart() = runTest {
        val server = Recorder { empty(204) }
        val api = ParityApi(server.configuration())

        api.invoice.uploadReceipt(
            invoiceId = 7,
            body = UploadReceiptBody(
                file = "abc".encodeToByteArray(), caption = "receipt", tags = listOf("a", "b"), amount = BigDecimal("12.30"),
                status = InvoiceStatus.Paid, metadata = UploadReceiptBodyMetadata(source = "scan"),
            ),
        )

        val body = assertIs<HttpBody.Bytes>(server.last.body)
        assertTrue(body.contentType.startsWith("multipart/form-data; boundary="))
        assertEquals(multipart(body.contentType.removePrefix("multipart/form-data; boundary=")), body.bytes().decodeToString())
        assertEquals("https://api.example.com/invoices/7/receipt", server.last.url)
    }

    @Test
    fun aFormBodyLeavesNullOutAndRepeatsAList() = runTest {
        val server = Recorder { empty(204) }
        val api = ParityApi(server.configuration())

        api.session.signIn(SignInBody(userName = "ana maria", remember = true, scopes = listOf("a", "b"), note = null))

        val body = assertIs<HttpBody.Bytes>(server.last.body)
        assertEquals("application/x-www-form-urlencoded", body.contentType)
        assertEquals("user_name=ana%20maria&remember=true&scopes=a&scopes=b", body.bytes().decodeToString())
    }

    // What both platforms send for the receipt of aMultipartBodyHas….
    private fun multipart(boundary: String): String {
        fun part(name: String, headers: String, value: String) =
            "--$boundary\r\nContent-Disposition: form-data; name=\"$name\"$headers\r\n\r\n$value\r\n"
        return part("file", "; filename=\"file\"\r\nContent-Type: application/octet-stream", "abc") +
            part("caption", "", "receipt") + part("tags", "", "a") + part("tags", "", "b") +
            part("amount", "", "12.3") + part("status", "", "paid") +
            part("metadata", "\r\nContent-Type: application/json", """{"source":"scan"}""") +
            "--$boundary--\r\n"
    }
}
