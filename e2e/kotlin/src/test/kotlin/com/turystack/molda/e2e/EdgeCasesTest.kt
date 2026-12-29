package com.turystack.molda.e2e

import com.turystack.molda.e2e.edgecases.Attachment
import com.turystack.molda.e2e.edgecases.CardPayment
import com.turystack.molda.e2e.edgecases.CardPaymentMethod
import com.turystack.molda.e2e.edgecases.CreateOrderErrorCode
import com.turystack.molda.e2e.edgecases.EdgeCasesApi
import com.turystack.molda.e2e.edgecases.ListOrdersResponse
import com.turystack.molda.e2e.edgecases.Money
import com.turystack.molda.e2e.edgecases.Order
import com.turystack.molda.e2e.edgecases.OrderInput
import com.turystack.molda.e2e.edgecases.OrderInputLines
import com.turystack.molda.e2e.edgecases.OrderStatus
import com.turystack.molda.e2e.edgecases.Payment
import com.turystack.molda.e2e.edgecases.Priority
import com.turystack.molda.e2e.edgecases.UpdateOrderBody
import com.turystack.molda.e2e.edgecases.UploadAttachmentBody
import com.turystack.molda.runtime.ApiException
import com.turystack.molda.runtime.ClientConfiguration
import com.turystack.molda.runtime.Field
import com.turystack.molda.runtime.HttpBody
import com.turystack.molda.runtime.HttpResponse
import com.turystack.molda.runtime.MoldaDecodingJson
import com.turystack.molda.runtime.MoldaJson
import com.turystack.molda.runtime.RetryMiddleware
import com.turystack.molda.runtime.Validation
import com.turystack.molda.runtime.ValidationIssue
import com.turystack.molda.runtime.ValidationResult
import kotlinx.coroutines.test.runTest
import kotlinx.datetime.Instant
import kotlinx.datetime.LocalDate
import kotlinx.serialization.SerializationException
import java.math.BigDecimal
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertSame
import kotlin.test.assertTrue

class EdgeCasesTest {
    private val orderId = UUID.fromString("6f1c2d3e-4b5a-4c7d-8e9f-a0b1c2d3e4f5")

    private val orderText =
        """{"created_at":"2026-01-01T10:00:00Z","order_id":"6f1c2d3e-4b5a-4c7d-8e9f-a0b1c2d3e4f5","kind":"order","status":"shipped","sequence":9007199254740993,"total":{"amount":12.3,"currency":"BRL"},"delivery_date":"2026-02-03","lines":[{"sku":"A-1","quantity":2}],"payment":{"method":"CardPayment","last_digits":"4242"}}"""

    @Test
    fun aWriteWithAnIdempotencyKeyIsRetriedWithTheSameKey() = runTest {
        val server = Recorder { empty(503) }
        val api = EdgeCasesApi(
            ClientConfiguration(
                baseUrl = "https://api.example.com",
                transport = server,
                middlewares = listOf(RetryMiddleware()),   // waits on runTest's virtual time
            ),
        )
        val input = OrderInput(total = Money(BigDecimal("1"), "BRL"), lines = listOf(OrderInputLines(sku = "A-1")))

        runCatching { api.order.createOrder(input) }
        val keys = server.requests.map { it.header("idempotency-key") }
        assertEquals(2, keys.size)
        assertTrue(keys[0] != null && keys[0] == keys[1])
        assertTrue(server.requests.all { it.isIdempotent })

        runCatching { api.order.createOrder(input, idempotencyKey = "outbox-1") }
        assertEquals(listOf("outbox-1", "outbox-1"), server.requests.takeLast(2).map { it.header("idempotency-key") })
        assertTrue(keys[0] != server.requests[2].header("idempotency-key"))
    }

    @Test
    fun scalarsRoundTripWithDateTimeInMilliseconds() {
        val order = MoldaJson.decodeFromString(Order.serializer(), orderText)
        assertEquals(Instant.parse("2026-01-01T10:00:00Z"), order.createdAt)
        assertEquals(orderId, order.orderId)
        assertEquals(9007199254740993L, order.sequence)
        assertEquals(BigDecimal("12.3"), order.total.amount)
        assertEquals(LocalDate(2026, 2, 3), order.deliveryDate)
        assertSame(OrderStatus.Shipped, order.status)
        assertEquals(Payment.CardPayment(CardPayment(CardPaymentMethod.CardPayment, "4242")), order.payment)

        val written = MoldaJson.encodeToString(Order.serializer(), order)
        assertEquals(orderText.replace("10:00:00Z", "10:00:00.000Z"), written)
        assertEquals(order, MoldaJson.decodeFromString(Order.serializer(), written))
    }

    @Test
    fun bytesAreStandardBase64AndAnythingElseFailsToDecode() {
        val text = """{"attachment_id":"6f1c2d3e-4b5a-4c7d-8e9f-a0b1c2d3e4f5","size_bytes":2,"content":"+/8="}"""
        val attachment = MoldaJson.decodeFromString(Attachment.serializer(), text)
        assertContentEquals(byteArrayOf(0xFB.toByte(), 0xFF.toByte()), attachment.content)
        assertEquals(text, MoldaJson.encodeToString(Attachment.serializer(), attachment))
        assertFailsWith<SerializationException> { MoldaJson.decodeFromString(Attachment.serializer(), text.replace("+/8=", "-_8=")) }
    }

    @Test
    fun aSentBodyNeverEscapesASlash() = runTest {
        val server = Recorder { json(201, orderText) }
        EdgeCasesApi(server.configuration()).order.createOrder(OrderInput(total = Money(BigDecimal("1"), "BRL"), lines = listOf(OrderInputLines(sku = "A/1"))))
        assertTrue(server.last.bodyText!!.contains(""""sku":"A/1""""), server.last.bodyText)
    }

    @Test
    fun aPayloadMissingARequiredNullableKeyReadsNullThroughMoldaDecodingJson() {
        assertFailsWith<SerializationException> { MoldaJson.decodeFromString(ListOrdersResponse.serializer(), """{"data":[]}""") }
        assertNull(MoldaDecodingJson.decodeFromString(ListOrdersResponse.serializer(), """{"data":[]}""").nextCursor)
    }

    @Test
    fun unknownValuesDecodeAndTheFallbackResolvesThem() {
        val text = orderText.replace("\"shipped\"", "\"returned\"").replace("\"method\":\"CardPayment\"", "\"method\":\"Boleto\"")
        val order = MoldaJson.decodeFromString(Order.serializer(), text)
        assertEquals(OrderStatus.Unknown("returned"), order.status)
        assertSame(OrderStatus.Draft, order.status.resolved())
        assertSame(OrderStatus.Shipped, OrderStatus.Shipped.resolved())
        assertIs<Payment.Unknown>(order.payment)
        assertSame(Priority.Value1, MoldaJson.decodeFromString(Priority.serializer(), "7").resolved())
        assertEquals(text.replace("10:00:00Z", "10:00:00.000Z"), MoldaJson.encodeToString(Order.serializer(), order))
    }

    @Test
    fun nestedRulesReportTheirPath() {
        val order = MoldaJson.decodeFromString(Order.serializer(), orderText)
        val broken = order.copy(
            sequence = 0,
            total = Money(BigDecimal("1"), "US"),
            lines = emptyList(),
            payment = Payment.CardPayment(CardPayment(CardPaymentMethod.CardPayment, "42a")),
        )
        assertEquals(
            ValidationResult.Failure(
                listOf(
                    ValidationIssue(listOf("sequence"), "too_small", mapOf("minimum" to "0", "origin" to "number", "inclusive" to "false")),
                    ValidationIssue(listOf("total", "currency"), "too_small", mapOf("minimum" to "3", "origin" to "string", "inclusive" to "true")),
                    ValidationIssue(listOf("lines"), "too_small", mapOf("minimum" to "1", "origin" to "array", "inclusive" to "true")),
                    ValidationIssue(listOf("payment", "last_digits"), "invalid_format", mapOf("format" to "regex", "origin" to "string", "pattern" to "^[0-9]{4}$")),
                ),
            ),
            Validation.safeParse(broken),
        )
    }

    @Test
    @Suppress("DEPRECATION")
    fun aPatchLeavesAnAbsentFieldOutAndWritesNull() = runTest {
        val server = Recorder { json(200, orderText) }
        val api = EdgeCasesApi(server.configuration())

        api.order.updateOrder(orderId, UpdateOrderBody())
        assertEquals("{}", server.last.bodyText)
        assertEquals("https://api.example.com/orders/6f1c2d3e-4b5a-4c7d-8e9f-a0b1c2d3e4f5", server.last.url)

        api.order.updateOrder(orderId, UpdateOrderBody(note = Field.Null, priority = Field.Value(Priority.Value2)))
        assertEquals("""{"note":null,"priority":2}""", server.last.bodyText)

        val body = MoldaJson.decodeFromString(UpdateOrderBody.serializer(), """{"note":null}""")
        assertEquals(Field.Null, body.note)
        assertEquals(Field.Absent, body.priority)
    }

    @Test
    fun aNullQueryParameterIsWrittenAndAnAbsentOneIsNot() = runTest {
        val server = Recorder { json(200, """{"data":[],"next_cursor":null}""") }
        val api = EdgeCasesApi(server.configuration())
        assertNull(api.order.listOrders().nextCursor)
        assertEquals("https://api.example.com/orders", server.last.url)
        api.order.listOrders(nextCursor = Field.Null)
        assertEquals("https://api.example.com/orders?next_cursor=null", server.last.url)
        api.order.listOrders(status = com.turystack.molda.e2e.edgecases.ListOrdersStatus.Closed, nextCursor = Field.Value("c 1"))
        assertEquals("https://api.example.com/orders?status=closed&next_cursor=c%201", server.last.url)
        api.order.postOrdersOrderIdCancel(orderId, xRequestId = "req-7")
        assertEquals("req-7", server.last.header("x-request-id"))
    }

    @Test
    fun theCatalogueCodeOfA422IsMatchedByTheOperationsErrorCode() = runTest {
        var code = "order.invalid_total"
        val api = EdgeCasesApi(
            Recorder { json(422, """{"status_code":422,"code":"$code","message":"Invalid total"}""") }.configuration(),
        )
        val input = OrderInput(total = Money(BigDecimal("10.00"), "BRL"), lines = listOf(OrderInputLines(sku = "A-1")))
        val failure = assertFailsWith<ApiException> { api.order.createOrder(input) }
        assertEquals(422, failure.status)
        assertSame(CreateOrderErrorCode.OrderInvalidTotal, CreateOrderErrorCode.of(failure))

        code = "order.new_rule"
        assertEquals(CreateOrderErrorCode.Unknown("order.new_rule"), CreateOrderErrorCode.of(assertFailsWith<ApiException> { api.order.createOrder(input) }))
    }

    @Test
    fun aWriteOnlyPropertyIsSentAndATextAnswerIsReadAsText() = runTest {
        val server = Recorder { request ->
            if (request.path == "/health") HttpResponse(200, mapOf("content-type" to "text/plain"), "alive".encodeToByteArray())
            else json(201, orderText)
        }
        val api = EdgeCasesApi(server.configuration())
        assertEquals("alive", api.default.health())
        api.order.createOrder(OrderInput(total = Money(BigDecimal("1.50"), "BRL"), lines = emptyList(), cardToken = "tok"))
        // A decimal is written in its shortest plain digits, as Swift's Decimal writes it.
        assertEquals("""{"total":{"amount":1.5,"currency":"BRL"},"lines":[],"card_token":"tok"}""", server.last.bodyText)
    }

    @Test
    fun aMultipartBodyCarriesAFileAndAText() = runTest {
        val server = Recorder { json(201, """{"attachment_id":"6f1c2d3e-4b5a-4c7d-8e9f-a0b1c2d3e4f5","size_bytes":3}""") }
        val api = EdgeCasesApi(server.configuration())
        val attachment = api.upload.uploadAttachment(UploadAttachmentBody(file = "abc".encodeToByteArray(), caption = "receipt"))
        assertEquals(3L, attachment.sizeBytes)
        val body = assertIs<HttpBody.Bytes>(server.last.body)
        assertTrue(body.contentType.startsWith("multipart/form-data; boundary="))
        val text = body.bytes().decodeToString()
        assertTrue(text.contains("Content-Disposition: form-data; name=\"file\"; filename=\"file\"\r\nContent-Type: application/octet-stream\r\n\r\nabc\r\n"), text)
        assertTrue(text.contains("Content-Disposition: form-data; name=\"caption\"\r\n\r\nreceipt\r\n"), text)
    }
}
