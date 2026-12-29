import EdgeCases
import Foundation
import MoldaQuery
import MoldaRuntime
import Testing

// Every Swift snippet of molda/README.md, word for word, between a `README:begin` and a `README:end`
// line: src/readme.test.ts fails when the README and these regions part ways, so each snippet the
// README shows is code this gate compiles and runs (against edge-cases.yaml, module EdgeCases).

private struct SignedInSession: BearerTokenProvider {
    func token() async -> String? { "access" }
    func refreshToken() async throws -> String? { nil }
}

private func configuredApi(session: some BearerTokenProvider) -> EdgeCasesApi {
    // README:begin
    let api = EdgeCasesApi(configuration: ClientConfiguration(
        baseURL: URL(string: EdgeCasesApi.servers[0])!,
        middlewares: [BearerAuthMiddleware(provider: session), LocaleMiddleware { "pt-BR" }]
    ))
    // README:end
    return api
}

private func openOrders(api: EdgeCasesApi) async throws -> [Order] {
    // README:begin
    let page = try await api.order.listOrders(status: .open)
    let orders: [Order] = page.data
    // README:end
    return orders
}

@MainActor
private func serverState(api: EdgeCasesApi, queryClient: QueryClient) -> (InfiniteQuery<ListOrdersResponse, Order>, Mutation<OrderInput, Order>) {
    // README:begin
    let orders = queryClient.infiniteQuery(api.order.listOrdersInfiniteQuery(status: .open))   // pages through next_cursor
    let createOrder = queryClient.mutation(api.order.createOrderMutation())                   // refetches the order reads
    // README:end
    return (orders, createOrder)
}

private func placeOrder(api: EdgeCasesApi) async throws -> String {
    // README:begin
    let input = OrderInput(total: Money(amount: Decimal(string: "19.90")!, currency: "BRL"), lines: [OrderInputLines(sku: "A-1")])
    do {
        let order = try await api.order.createOrder(body: input)
        return "placed \(order.orderId)"
    } catch let MoldaError.api(error) where error.code == "order.limit_reached" {
        return "limit reached: \(error.message)"
    } catch {
        switch CreateOrderErrorCode(error) {
        case .orderInvalidTotal: return "check the total"
        case .unknown(let code): return "a code this build does not know: \(code)"
        default: throw error
        }
    }
    // README:end
}

private func describe(_ order: Order) -> String {
    // README:begin
    switch order.status {
    case .draft, .placed: return "in progress"
    case .shipped: return "on its way"
    case .unknown(let raw): return "\(raw), shown as \(order.status.resolved)"
    }
    // README:end
}

private func clearNote(api: EdgeCasesApi, orderId: UUID) async throws -> Order {
    // README:begin
    // `note` becomes null, `priority` 3, `total` is left as it is (absent is never written).
    let body = UpdateOrderBody(note: .null, priority: .value(.value3))
    let order = try await api.order.updateOrder(orderId: orderId, body: body)
    // README:end
    return order
}

private func currencyIssues() -> [ValidationIssue] {
    // README:begin
    let input = OrderInput(total: Money(amount: 10, currency: "R$"), lines: [])
    switch Validation.safeParse(input) {
    case .success:
        return []
    case .failure(let issues):
        // [ValidationIssue(path: ["total", "currency"], code: "too_small", params: ["minimum": "3", …])]
        return issues
    }
    // README:end
}

private func cachedPage(data: Data) throws -> ListOrdersResponse {
    // README:begin
    let page = try MoldaJSON.decoder().decode(ListOrdersResponse.self, from: data)
    // README:end
    return page
}

/// native-ui's option, `TurySelectOption(id:label:)`: the generated module never imports native-ui.
private struct TurySelectOption: Equatable {
    var id: String
    var label: String
}

private func statusPicker(order: Order, catalogue: [String: String], selectedId: String) -> (String, [TurySelectOption], OrderStatus?) {
    // README:begin
    let words: (String) -> String? = { catalogue[$0] }        // the app's own words, by key
    let badge = order.status.label(words)                      // "order.enums.OrderStatus.shipped" → "Enviado"
    let options = OrderStatus.options(including: order.status).map { TurySelectOption(id: $0.id, label: $0.label(words)) }
    let picked = OrderStatus(optionId: selectedId)             // the Select's value back as the enum
    // README:end
    return (badge, options, picked)
}

private func stepIssues(catalogue: [String: String]) -> (Bool, [String?]) {
    let words: (String) -> String? = { catalogue[$0] }
    // README:begin
    let input = OrderInput(total: Money(amount: 10, currency: "R$"), lines: [])
    let step = Validation.safeParse(input, only: ["lines"])                       // this step's fields only: passes
    let currency = Validation.safeParse(input).issues(for: "total.currency")      // what the field shows
    let messages = currency.map { words($0.messageKey) }                          // "too_small" → react-i18n's words
    // README:end
    return (step.isSuccess, messages)
}

/// A progress bar the snippet updates.
private final class ProgressBar: @unchecked Sendable {
    private let lock = NSLock()
    private var values: [Double?] = []

    func update(_ fraction: Double?) {
        lock.withLock { values.append(fraction) }
    }

    var updates: [Double?] { lock.withLock { values } }
}

private func sendReceipt(api: EdgeCasesApi, photo: Data, bar: ProgressBar) async throws -> Data {
    // README:begin
    let attachment = try await api.upload.uploadAttachment(body: UploadAttachmentBody(file: photo, caption: "receipt")) { progress in
        bar.update(progress.fractionCompleted)                 // any thread: hop to the main actor to draw
    }
    let file = try await api.upload.downloadAttachment(attachmentId: attachment.attachmentId.uuidString) { bar.update($0.fractionCompleted) }
    // README:end
    return file
}

private func downloadLargeFile(api: EdgeCasesApi, attachmentId: String, bar: ProgressBar) async throws -> Data {
    // README:begin
    let file = try await api.upload.downloadAttachment(attachmentId: attachmentId, timeout: .seconds(30)) { bar.update($0.fractionCompleted) }
    // README:end
    return file
}

private func loggedApi(report: @escaping @Sendable (String) -> Void) -> EdgeCasesApi {
    // README:begin
    let logged = EdgeCasesApi(configuration: ClientConfiguration(
        baseURL: URL(string: EdgeCasesApi.servers[0])!,
        middlewares: [RequestIdMiddleware(), LoggingMiddleware { record in report(record.line) }]   // GET /uploads/{attachment_id}/content 200 12 ms request-id=…
    ))
    // README:end
    return logged
}

@MainActor
private func persistedClient(cacheFile: URL, report: (String) -> Void) async -> QueryClient {
    // README:begin
    let queryClient = QueryClient(persistence: QueryPersistence(
        store: FileQueryCacheStore(url: cacheFile),
        buster: "build-42",
        shouldPersist: { key in key.path.first == "order" }   // the reads that may go to disk, named by the app
    ))
    await queryClient.restorePersisted()                       // at start: the last answers, stale until fetched again
    for line in queryClient.inspect().lines { report(line) }   // order/listOrders?status=open success observers=1 fresh persisted
    // README:end
    return queryClient
}

/// A server that answers a file after `delay`, longer than the configuration's 10 s timeout.
private final class SlowTransport: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var sent: [HTTPRequest] = []
    private let delay: Duration

    init(delay: Duration) {
        self.delay = delay
    }

    func send(_ request: HTTPRequest) async throws -> HTTPResponse {
        lock.withLock { sent.append(request) }
        try await Task.sleep(for: delay)
        return HTTPResponse(status: 200, headers: ["content-type": "application/octet-stream"], body: Data([1, 2, 3]))
    }

    var timeouts: Set<Duration?> { lock.withLock { Set(sent.map(\.timeout)) } }
}

@Suite("README snippets")
struct ReadmeTests {
    private let orderJSON = #"{"created_at":"2026-01-01T10:00:00.000Z","kind":"order","lines":[{"quantity":1,"sku":"A-1"}],"order_id":"0f8fad5b-d9cb-469f-a165-70867728950e","sequence":1,"status":"shipped","total":{"amount":19.9,"currency":"BRL"}}"#

    @Test func theConfiguredClientBuildsWithoutTouchingTheNetwork() {
        let api = configuredApi(session: SignedInSession())
        _ = api.order
    }

    @Test func callingReadsTheFirstPage() async throws {
        let transport = StubTransport(body: #"{"data":[\#(orderJSON)],"next_cursor":null}"#)
        let orders = try await openOrders(api: EdgeCasesApi(configuration: configuration(transport)))

        #expect(orders.map(\.status) == [.shipped])
        #expect(transport.request?.queryString == "status=open")
    }

    @Test(arguments: [
        ("order.limit_reached", "limit reached: Too many"),
        ("order.invalid_total", "check the total"),
        ("order.new_rule", "a code this build does not know: order.new_rule"),
    ])
    func errorCodesAreMatchedByTheOperationsEnum(_ code: String, _ expected: String) async throws {
        let transport = StubTransport(status: 422, body: #"{"status_code":422,"code":"\#(code)","message":"Too many"}"#)

        #expect(try await placeOrder(api: EdgeCasesApi(configuration: configuration(transport))) == expected)
    }

    @Test func aCodeTheOperationDoesNotDeclareIsRethrown() async {
        let transport = StubTransport(status: 500, body: #"{"status_code":500,"message":"Down"}"#)
        let error = await moldaError { try await placeOrder(api: EdgeCasesApi(configuration: configuration(transport))) }

        #expect(error?.apiError?.status == 500)
    }

    @Test func anUnknownStatusIsShownByItsFallback() throws {
        let order = try decode(Order.self, orderJSON.replacingOccurrences(of: "shipped", with: "returned"))

        #expect(describe(order) == "returned, shown as draft")
        #expect(describe(try decode(Order.self, orderJSON)) == "on its way")
    }

    @Test func aPatchWritesNullAndLeavesAbsentOut() async throws {
        let transport = StubTransport(body: orderJSON)
        _ = try await clearNote(api: EdgeCasesApi(configuration: configuration(transport)), orderId: UUID())

        // Foundation's JSONEncoder keeps no key order: the body is compared as JSON.
        #expect(try decode(JSONValue.self, text(transport.request?.body)) == ["note": nil, "priority": 3])
    }

    @Test func validationReportsThePathAndZodsCode() {
        #expect(currencyIssues() == [
            ValidationIssue(path: ["total", "currency"], code: "too_small", params: ["minimum": "3", "origin": "string", "inclusive": "true"]),
        ])
    }

    @Test @MainActor func serverStateIsOneLinePerRead() {
        let api = EdgeCasesApi(configuration: configuration(StubTransport()))
        let (orders, createOrder) = serverState(api: api, queryClient: QueryClient(appLifecycle: nil, connectivity: nil))

        #expect(orders.request.key.description == "order/listOrders/infinite?status=open")
        #expect(api.order.createOrderMutation().invalidates == [QueryKey("order")])
        #expect(createOrder.state.status == .idle)
    }

    @Test func aCachedPageMissingANullableKeyDecodes() throws {
        #expect(try cachedPage(data: json(#"{"data":[]}"#)).nextCursor == nil)
    }

    @Test func anEnumIsABadgeAndASelect() throws {
        let catalogue = ["order.enums.OrderStatus.shipped": "Enviado", "order.enums.OrderStatus.draft": "Rascunho", "molda.enums.unknown": "Outro"]
        let (badge, options, picked) = statusPicker(order: try decode(Order.self, orderJSON), catalogue: catalogue, selectedId: "draft")
        #expect(badge == "Enviado")
        #expect(options == [TurySelectOption(id: "draft", label: "Rascunho"), TurySelectOption(id: "placed", label: "placed"), TurySelectOption(id: "shipped", label: "Enviado")])
        #expect(picked == .draft)

        let (unknownBadge, unknownOptions, _) = statusPicker(order: try decode(Order.self, orderJSON.replacingOccurrences(of: "shipped", with: "returned")), catalogue: catalogue, selectedId: "returned")
        #expect(unknownBadge == "Outro")
        #expect(unknownOptions.last == TurySelectOption(id: "returned", label: "Outro"))
    }

    @Test func aFormStepAndAFieldsMessages() {
        let (stepPasses, messages) = stepIssues(catalogue: ["too_small": "Too short or too small"])
        #expect(stepPasses)
        #expect(messages == ["Too short or too small"])
    }

    @Test func aLargeFileGetsItsOwnTimeout() async throws {
        // MoldaRuntime's HTTPClient has no injectable clock: this waits 10.5 s for real. Both calls run at once, so
        // the default one fails at 10 s while the one with `timeout: .seconds(30)` gets its file.
        let transport = SlowTransport(delay: .milliseconds(10_500))
        let api = EdgeCasesApi(configuration: ClientConfiguration(baseURL: baseURL, transport: transport))
        let bar = ProgressBar()

        async let large = downloadLargeFile(api: api, attachmentId: "a", bar: bar)
        async let bounded = moldaError { try await api.upload.downloadAttachment(attachmentId: "a") }

        #expect(try await large == Data([1, 2, 3]))
        guard case .network(let underlying) = await bounded else { Issue.record("expected .network"); return }
        #expect((underlying as? URLError)?.code == .timedOut)
        #expect(transport.timeouts == [.seconds(30), .seconds(10)])
    }

    @Test func theLoggedClientBuildsWithoutTouchingTheNetwork() {
        let lines = Lines()
        _ = loggedApi { lines.append($0) }.upload
        #expect(lines.all.isEmpty)
    }

    @Test func aGeneratedCallLogsItsPathTemplateNeverItsValues() async throws {
        let lines = Lines()
        let transport = StubTransport(body: "abc", headers: ["content-type": "application/octet-stream"])
        let api = EdgeCasesApi(configuration: ClientConfiguration(
            baseURL: baseURL,
            transport: transport,
            middlewares: [RequestIdMiddleware { "req-1" }, LoggingMiddleware { lines.append($0.line) }]
        ))
        _ = try await api.upload.downloadAttachment(attachmentId: "ana@example.com")

        #expect(transport.request?.pathTemplate == "/uploads/{attachment_id}/content")
        #expect(lines.all.count == 1)
        #expect(lines.all.first?.hasPrefix("GET /uploads/{attachment_id}/content 200 ") == true)
        #expect(lines.all.first?.hasSuffix(" ms request-id=req-1") == true)
        #expect(lines.all.first?.contains("ana") == false)
    }

    @Test @MainActor func anAnswerOutlivesTheClient() async throws {
        let cacheFile = FileManager.default.temporaryDirectory.appendingPathComponent("molda-readme-\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: cacheFile) }
        let api = EdgeCasesApi(configuration: configuration(StubTransport(body: #"{"data":[\#(orderJSON)],"next_cursor":null}"#)))
        var reported: [String] = []

        let first = await persistedClient(cacheFile: cacheFile) { reported.append($0) }
        await first.prefetch(api.order.listOrdersQuery(status: .open))
        await first.persistNow()
        #expect(reported.isEmpty)
        #expect(String(decoding: try Data(contentsOf: cacheFile), as: UTF8.self).contains(#""buster":"build-42""#))

        // The next launch: the answer is back before any request, decoded as the generated type, stale.
        let second = await persistedClient(cacheFile: cacheFile) { reported.append($0) }
        #expect(reported == ["order/listOrders?status=open restored"])
        let orders = second.query(api.order.listOrdersQuery(status: .open))
        #expect(orders.state.status == .success)
        #expect(orders.state.data?.data.map(\.status) == [.shipped])
        #expect(second.inspect().lines == ["order/listOrders?status=open success observers=0 stale persisted"])
    }

    @Test func aFileGoesUpAndComesDownWithItsProgress() async throws {
        let transport = ProgressTransport(body: Data(#"{"attachment_id":"0f8fad5b-d9cb-469f-a165-70867728950e","size_bytes":3}"#.utf8), contentType: "application/json")
        let bar = ProgressBar()
        let file = try await sendReceipt(api: EdgeCasesApi(configuration: ClientConfiguration(baseURL: baseURL, transport: transport)), photo: Data([1, 2, 3]), bar: bar)
        // The upload's two reports and its answer's, then the download's.
        #expect(bar.updates.count == 4)
        #expect(bar.updates.dropFirst().allSatisfy { $0 == 1 })
        #expect(transport.request?.path == "/uploads/0F8FAD5B-D9CB-469F-A165-70867728950E/content")
        #expect(!file.isEmpty)
    }
}

/// Collects reported lines from any thread.
private final class Lines: @unchecked Sendable {
    private let lock = NSLock()
    private var lines: [String] = []

    func append(_ line: String) { lock.withLock { lines.append(line) } }

    var all: [String] { lock.withLock { lines } }
}
