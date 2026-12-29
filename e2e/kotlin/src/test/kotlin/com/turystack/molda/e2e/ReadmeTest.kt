package com.turystack.molda.e2e

import com.turystack.molda.e2e.edgecases.CreateOrderErrorCode
import com.turystack.molda.e2e.edgecases.EdgeCasesApi
import com.turystack.molda.e2e.edgecases.ListOrdersResponse
import com.turystack.molda.e2e.edgecases.ListOrdersStatus
import com.turystack.molda.e2e.edgecases.Money
import com.turystack.molda.e2e.edgecases.Order
import com.turystack.molda.e2e.edgecases.OrderInput
import com.turystack.molda.e2e.edgecases.OrderInputLines
import com.turystack.molda.e2e.edgecases.OrderStatus
import com.turystack.molda.e2e.edgecases.Priority
import com.turystack.molda.e2e.edgecases.UpdateOrderBody
import com.turystack.molda.e2e.edgecases.UploadAttachmentBody
import com.turystack.molda.e2e.edgecases.createOrderMutation
import com.turystack.molda.e2e.edgecases.fromOptionId
import com.turystack.molda.e2e.edgecases.listOrdersInfiniteQuery
import com.turystack.molda.e2e.edgecases.listOrdersQuery
import com.turystack.molda.e2e.edgecases.options
import com.turystack.molda.query.FileQueryCacheStore
import com.turystack.molda.query.InfiniteQuery
import com.turystack.molda.query.Mutation
import com.turystack.molda.query.MutationStatus
import com.turystack.molda.query.QueryClient
import com.turystack.molda.query.QueryKey
import com.turystack.molda.query.QueryPersistence
import com.turystack.molda.query.QueryStatus
import com.turystack.molda.runtime.ApiException
import com.turystack.molda.runtime.BearerAuthMiddleware
import com.turystack.molda.runtime.ClientConfiguration
import com.turystack.molda.runtime.HttpResponse
import com.turystack.molda.runtime.HttpTransport
import com.turystack.molda.runtime.Field
import com.turystack.molda.runtime.LocaleMiddleware
import com.turystack.molda.runtime.LoggingMiddleware
import com.turystack.molda.runtime.MoldaDecodingJson
import com.turystack.molda.runtime.MoldaException
import com.turystack.molda.runtime.MoldaJson
import com.turystack.molda.runtime.RequestIdMiddleware
import com.turystack.molda.runtime.RequestTimeoutException
import com.turystack.molda.runtime.Validation
import com.turystack.molda.runtime.ValidationIssue
import com.turystack.molda.runtime.ValidationResult
import com.turystack.molda.runtime.issuesFor
import com.turystack.molda.runtime.label
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.runTest
import java.io.File
import java.math.BigDecimal
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds

// Every Kotlin snippet of molda/README.md, word for word, between a `README:begin` and a `README:end` line:
// src/readme.test.ts fails when the README and these regions part ways, so each snippet the README shows is code this
// gate compiles and runs (against edge-cases.yaml, package com.turystack.molda.e2e.edgecases).

class Session {
    suspend fun accessToken(): String? = "access"

    suspend fun refresh(): String? = null
}

private fun configuredApi(session: Session): EdgeCasesApi {
    // README:begin
    val api = EdgeCasesApi(
        ClientConfiguration(
            baseUrl = EdgeCasesApi.servers.first(),
            middlewares = listOf(
                BearerAuthMiddleware(token = { session.accessToken() }, refresh = { session.refresh() }),
                LocaleMiddleware { "pt-BR" },
            ),
        ),
    )
    // README:end
    return api
}

private suspend fun openOrders(api: EdgeCasesApi): List<Order> {
    // README:begin
    val page = api.order.listOrders(status = ListOrdersStatus.Open)
    val orders: List<Order> = page.data
    // README:end
    return orders
}

private fun serverState(api: EdgeCasesApi, queryClient: QueryClient): Pair<InfiniteQuery<ListOrdersResponse, Order>, Mutation<OrderInput, Order>> {
    // README:begin
    val orders = queryClient.infiniteQuery(api.order.listOrdersInfiniteQuery(status = ListOrdersStatus.Open))   // pages through next_cursor
    val createOrder = queryClient.mutation(api.order.createOrderMutation())                                    // refetches the order reads
    // README:end
    return orders to createOrder
}

private suspend fun placeOrder(api: EdgeCasesApi): String {
    // README:begin
    val input = OrderInput(total = Money(BigDecimal("19.90"), "BRL"), lines = listOf(OrderInputLines(sku = "A-1")))
    return try {
        val order = api.order.createOrder(input)
        "placed ${order.orderId}"
    } catch (exception: ApiException) {
        when (CreateOrderErrorCode.of(exception)) {
            CreateOrderErrorCode.OrderLimitReached -> "limit reached: ${exception.message}"
            CreateOrderErrorCode.OrderInvalidTotal -> "check the total"
            is CreateOrderErrorCode.Unknown -> "a code this build does not know: ${exception.code}"
            else -> throw exception
        }
    }
    // README:end
}

private fun describe(order: Order): String {
    // README:begin
    return when (val status = order.status) {
        OrderStatus.Draft, OrderStatus.Placed -> "in progress"
        OrderStatus.Shipped -> "on its way"
        is OrderStatus.Unknown -> "${status.raw}, shown as ${status.resolved().raw}"
    }
    // README:end
}

@Suppress("DEPRECATION")
private suspend fun clearNote(api: EdgeCasesApi, orderId: UUID): Order {
    // README:begin
    // `note` becomes null, `priority` 3, `total` is left as it is (absent is never written).
    val body = UpdateOrderBody(note = Field.Null, priority = Field.Value(Priority.Value3))
    val order = api.order.updateOrder(orderId, body)
    // README:end
    return order
}

private fun currencyIssues(): List<ValidationIssue> {
    // README:begin
    val input = OrderInput(total = Money(BigDecimal("10"), "R$"), lines = emptyList())
    return when (val result = Validation.safeParse(input)) {
        is ValidationResult.Success -> emptyList()
        // [ValidationIssue(path=[total, currency], code=too_small, params={minimum=3, …})]
        is ValidationResult.Failure -> result.issues
    }
    // README:end
}

private fun cachedPage(text: String): ListOrdersResponse {
    // README:begin
    val page = MoldaDecodingJson.decodeFromString(ListOrdersResponse.serializer(), text)
    // README:end
    return page
}

private fun statusPicker(order: Order, catalogue: Map<String, String>, selectedId: String): Triple<String, List<SelectOption>, OrderStatus?> {
    // README:begin
    val words: (String) -> String? = { catalogue[it] }       // the app's own words, by key
    val badge = order.status.label(words)                     // "order.enums.OrderStatus.shipped" → "Enviado"
    val options = OrderStatus.options(including = order.status).map { SelectOption(id = it.id, label = it.label(words)) }
    val picked = OrderStatus.fromOptionId(selectedId)         // the Select's value back as the enum
    // README:end
    return Triple(badge, options, picked)
}

private fun stepIssues(catalogue: Map<String, String>): Pair<Boolean, List<String?>> {
    val words: (String) -> String? = { catalogue[it] }
    // README:begin
    val input = OrderInput(total = Money(BigDecimal("10"), "R$"), lines = emptyList())
    val step = Validation.safeParse(input, only = listOf("lines"))                // this step's fields only: passes
    val currency = Validation.safeParse(input).issuesFor("total.currency")        // what the field shows
    val messages = currency.map { words(it.messageKey) }                          // "too_small" → react-i18n's words
    // README:end
    return (step is ValidationResult.Success) to messages
}

/** A progress bar the snippet updates. */
private class ProgressBar {
    val updates = java.util.Collections.synchronizedList(ArrayList<Double?>())

    fun update(fraction: Double?) {
        updates.add(fraction)
    }
}

private suspend fun sendReceipt(api: EdgeCasesApi, photo: ByteArray, bar: ProgressBar): ByteArray {
    // README:begin
    val attachment = api.upload.uploadAttachment(UploadAttachmentBody(file = photo, caption = "receipt")) { progress ->
        bar.update(progress.fractionCompleted)                // any thread: post to the main one to draw
    }
    val file = api.upload.downloadAttachment(attachment.attachmentId.toString()) { bar.update(it.fractionCompleted) }
    // README:end
    return file
}

private suspend fun downloadLargeFile(api: EdgeCasesApi, attachmentId: String, bar: ProgressBar): ByteArray {
    // README:begin
    val file = api.upload.downloadAttachment(attachmentId, timeout = 30.seconds) { bar.update(it.fractionCompleted) }
    // README:end
    return file
}

private fun loggedApi(report: (String) -> Unit): EdgeCasesApi {
    // README:begin
    val logged = EdgeCasesApi(
        ClientConfiguration(
            baseUrl = EdgeCasesApi.servers.first(),
            middlewares = listOf(RequestIdMiddleware(), LoggingMiddleware { record -> report(record.line) }),   // GET /uploads/{attachment_id}/content 200 12 ms request-id=…
        ),
    )
    // README:end
    return logged
}

private suspend fun persistedClient(applicationScope: CoroutineScope, cacheFile: File, report: (String) -> Unit): QueryClient {
    // README:begin
    val queryClient = QueryClient(
        applicationScope,
        persistence = QueryPersistence(FileQueryCacheStore(cacheFile), buster = "build-42") { key ->
            key.path.firstOrNull() == "order"   // the reads that may go to disk, named by the app
        },
    )
    queryClient.restorePersisted()                           // at start: the last answers, stale until fetched again
    for (line in queryClient.inspect().lines) report(line)   // order/listOrders?status=open success observers=1 fresh persisted
    // README:end
    return queryClient
}

class ReadmeTest {
    private val orderText =
        """{"created_at":"2026-01-01T10:00:00.000Z","order_id":"0f8fad5b-d9cb-469f-a165-70867728950e","kind":"order","status":"shipped","sequence":1,"total":{"amount":19.9,"currency":"BRL"},"lines":[{"sku":"A-1","quantity":1}]}"""

    @Test
    fun theConfiguredClientBuildsWithoutTouchingTheNetwork() {
        configuredApi(Session()).order
    }

    @Test
    fun callingReadsTheFirstPage() = runTest {
        val server = Recorder { json(200, """{"data":[$orderText],"next_cursor":null}""") }
        assertEquals(listOf<OrderStatus>(OrderStatus.Shipped), openOrders(EdgeCasesApi(server.configuration())).map { it.status })
        assertEquals("https://api.example.com/orders?status=open", server.last.url)
    }

    @Test
    fun errorCodesAreMatchedByTheOperationsEnum() = runTest {
        for ((code, expected) in listOf(
            "order.limit_reached" to "limit reached: Too many",
            "order.invalid_total" to "check the total",
            "order.new_rule" to "a code this build does not know: order.new_rule",
        )) {
            val server = Recorder { json(422, """{"status_code":422,"code":"$code","message":"Too many"}""") }
            assertEquals(expected, placeOrder(EdgeCasesApi(server.configuration())))
        }
    }

    @Test
    fun anAnswerWithoutACodeIsRethrown() = runTest {
        val server = Recorder { json(500, """{"status_code":500,"message":"Down"}""") }
        assertEquals(500, assertFailsWith<ApiException> { placeOrder(EdgeCasesApi(server.configuration())) }.status)
    }

    @Test
    fun anUnknownStatusIsShownByItsFallback() {
        assertEquals("returned, shown as draft", describe(MoldaJson.decodeFromString(Order.serializer(), orderText.replace("shipped", "returned"))))
        assertEquals("on its way", describe(MoldaJson.decodeFromString(Order.serializer(), orderText)))
    }

    @Test
    fun aPatchWritesNullAndLeavesAbsentOut() = runTest {
        val server = Recorder { json(200, orderText) }
        clearNote(EdgeCasesApi(server.configuration()), UUID.randomUUID())
        assertEquals("""{"note":null,"priority":3}""", server.last.bodyText)
    }

    @Test
    fun validationReportsThePathAndZodsCode() {
        assertEquals(
            listOf(ValidationIssue(listOf("total", "currency"), "too_small", mapOf("minimum" to "3", "origin" to "string", "inclusive" to "true"))),
            currencyIssues(),
        )
    }

    @Test
    fun serverStateIsOneLinePerRead() = runTest {
        val api = EdgeCasesApi(Recorder { empty(204) }.configuration())
        val (orders, createOrder) = serverState(api, QueryClient(backgroundScope))
        assertEquals("order/listOrders/infinite?status=open", orders.request.key.description)
        assertEquals(listOf(QueryKey("order")), api.order.createOrderMutation().invalidates)
        assertEquals(MutationStatus.Idle, createOrder.state.value.status)
    }

    @Test
    fun aCachedPageMissingANullableKeyDecodes() {
        assertNull(cachedPage("""{"data":[]}""").nextCursor)
    }

    @Test
    fun anEnumIsABadgeAndASelect() {
        val catalogue = mapOf("order.enums.OrderStatus.shipped" to "Enviado", "order.enums.OrderStatus.draft" to "Rascunho", "molda.enums.unknown" to "Outro")
        val (badge, options, picked) = statusPicker(MoldaJson.decodeFromString(Order.serializer(), orderText), catalogue, "draft")
        assertEquals("Enviado", badge)
        assertEquals(listOf(SelectOption("draft", "Rascunho"), SelectOption("placed", "placed"), SelectOption("shipped", "Enviado")), options)
        assertEquals(OrderStatus.Draft, picked)

        val (unknownBadge, unknownOptions) = statusPicker(MoldaJson.decodeFromString(Order.serializer(), orderText.replace("shipped", "returned")), catalogue, "returned")
        assertEquals("Outro", unknownBadge)
        assertEquals(SelectOption("returned", "Outro"), unknownOptions.last())
    }

    @Test
    fun aFormStepAndAFieldsMessages() {
        val (stepPasses, messages) = stepIssues(mapOf("too_small" to "Too short or too small"))
        assertEquals(true, stepPasses)
        assertEquals(listOf<String?>("Too short or too small"), messages)
    }

    @Test
    fun aLargeFileGetsItsOwnTimeout() = runTest {
        // runTest's virtual clock: the server takes 15 s, longer than the configuration's 10 s, and no real time passes.
        val timeouts = java.util.Collections.synchronizedList(ArrayList<Duration?>())
        val slow = HttpTransport { request ->
            timeouts.add(request.timeout)
            delay(15.seconds)
            HttpResponse(200, mapOf("content-type" to "application/octet-stream"), byteArrayOf(1, 2, 3))
        }
        val api = EdgeCasesApi(ClientConfiguration(baseUrl = "https://api.example.com", transport = slow))

        assertEquals(listOf<Byte>(1, 2, 3), downloadLargeFile(api, "a", ProgressBar()).toList())
        val failure = assertFailsWith<MoldaException.Network> { api.upload.downloadAttachment("a") }
        assertIs<RequestTimeoutException>(failure.cause)
        assertEquals(listOf<Duration?>(30.seconds, 10.seconds), timeouts.toList())
    }

    @Test
    fun theLoggedClientBuildsWithoutTouchingTheNetwork() {
        val lines = mutableListOf<String>()
        loggedApi { lines += it }.upload
        assertEquals(emptyList(), lines)
    }

    @Test
    fun aGeneratedCallLogsItsPathTemplateNeverItsValues() = runTest {
        val lines = mutableListOf<String>()
        val transport = Recorder { HttpResponse(200, mapOf("content-type" to "application/octet-stream"), "abc".encodeToByteArray()) }
        val api = EdgeCasesApi(
            ClientConfiguration(
                baseUrl = "https://api.example.com",
                transport = transport,
                middlewares = listOf(RequestIdMiddleware(generate = { "req-1" }), LoggingMiddleware { lines += it.line }),
            ),
        )
        api.upload.downloadAttachment("ana@example.com")

        assertEquals("/uploads/{attachment_id}/content", transport.last.pathTemplate)
        assertEquals(1, lines.size)
        assertEquals(true, lines.single().startsWith("GET /uploads/{attachment_id}/content 200 "))
        assertEquals(true, lines.single().endsWith(" ms request-id=req-1"))
        assertEquals(false, lines.single().contains("ana"))
    }

    @Test
    fun anAnswerOutlivesTheClient() = runTest {
        val cacheFile = File.createTempFile("molda-readme-", ".json").also { it.delete() }
        try {
            val api = EdgeCasesApi(Recorder { json(200, """{"data":[$orderText],"next_cursor":null}""") }.configuration())
            val reported = mutableListOf<String>()

            val first = persistedClient(backgroundScope, cacheFile) { reported += it }
            first.prefetch(api.order.listOrdersQuery(status = ListOrdersStatus.Open))
            first.persistNow()
            assertEquals(emptyList(), reported)
            assertEquals(true, cacheFile.readText().contains("\"buster\":\"build-42\""))

            // The next launch: the answer is back before any request, decoded as the generated type, stale.
            val second = persistedClient(backgroundScope, cacheFile) { reported += it }
            assertEquals(listOf("order/listOrders?status=open restored"), reported)
            val orders = second.query(api.order.listOrdersQuery(status = ListOrdersStatus.Open))
            assertEquals(QueryStatus.Success, orders.current.status)
            assertEquals(listOf<OrderStatus>(OrderStatus.Shipped), orders.current.data?.data?.map { it.status })
            assertEquals(listOf("order/listOrders?status=open success observers=0 stale persisted"), second.inspect().lines)
        } finally {
            cacheFile.delete()
        }
    }

    @Test
    fun aFileGoesUpAndComesDownWithItsProgress() = runTest {
        val transport = ProgressTransport("""{"attachment_id":"0f8fad5b-d9cb-469f-a165-70867728950e","size_bytes":3}""".encodeToByteArray(), "application/json")
        val bar = ProgressBar()
        val file = sendReceipt(EdgeCasesApi(transport.configuration()), byteArrayOf(1, 2, 3), bar)
        // The upload's two reports and its answer's, then the download's.
        assertEquals(4, bar.updates.size)
        assertEquals(listOf<Double?>(1.0, 1.0, 1.0), bar.updates.drop(1))
        assertEquals("/uploads/0f8fad5b-d9cb-469f-a165-70867728950e/content", transport.requests.last().path)
        assertEquals(true, file.isNotEmpty())
    }
}
