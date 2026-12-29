import EdgeCases
import Foundation
import MoldaRuntime
import Testing

private let orderJSON = #"""
{"attachment":{"attachment_id":"e621e1f8-c36c-495a-93fc-0c247a3e6e5f","content":"AAEC","size_bytes":9007199254740993},"created_at":"2026-01-01T10:00:00.123Z","delivery_date":"2026-05-17","kind":"order","lines":[{"quantity":2,"sku":"A-1"}],"metadata":{"gift":"yes"},"order_id":"0f8fad5b-d9cb-469f-a165-70867728950e","payment":{"key":"ana@pix","method":"PixPayment"},"sequence":9007199254740993,"status":"placed","total":{"amount":19.99,"currency":"BRL"}}
"""#

@Suite("edge-cases.yaml")
struct EdgeCasesTests {
    @Test func int64DecimalUUIDDateAndDateTimeRoundTrip() throws {
        let order = try decode(Order.self, orderJSON)

        #expect(order.sequence == 9_007_199_254_740_993)
        #expect(order.total.amount == Decimal(string: "19.99"))
        #expect(order.orderId == UUID(uuidString: "0F8FAD5B-D9CB-469F-A165-70867728950E"))
        #expect(order.deliveryDate == CalendarDate(year: 2026, month: 5, day: 17))
        #expect(order.createdAt == Date(timeIntervalSince1970: 1_767_261_600.123))
        #expect(order.attachment?.content == Data([0, 1, 2]))
        #expect(order.payment == .pixPayment(PixPayment(method: .pixPayment, key: "ana@pix")))
        #expect(try encodedJSON(order) == orderJSON)
        #expect(Validation.safeParse(order).isSuccess)
    }

    @Test func bytesAreStandardBase64AndAnythingElseFailsToDecode() throws {
        let attachment = try decode(Attachment.self, #"{"attachment_id":"e621e1f8-c36c-495a-93fc-0c247a3e6e5f","content":"+/8=","size_bytes":2}"#)

        #expect(attachment.content == Data([0xFB, 0xFF]))
        #expect(try encodedJSON(attachment) == #"{"attachment_id":"e621e1f8-c36c-495a-93fc-0c247a3e6e5f","content":"+/8=","size_bytes":2}"#)
        #expect(throws: DecodingError.self) {
            try decode(Attachment.self, #"{"attachment_id":"e621e1f8-c36c-495a-93fc-0c247a3e6e5f","content":"-_8=","size_bytes":2}"#)
        }
    }

    @Test func aSentBodyNeverEscapesASlash() async throws {
        let transport = StubTransport(status: 201, body: orderJSON)
        let api = EdgeCasesApi(configuration: configuration(transport))

        _ = try await api.order.createOrder(body: OrderInput(total: Money(amount: 1, currency: "BRL"), lines: [OrderInputLines(sku: "A/1")]))

        let sent = text(transport.request?.body)
        #expect(sent.contains(#""sku":"A/1""#))
    }

    @Test func aWriteWithAnIdempotencyKeyIsRetriedWithTheSameKey() async throws {
        let transport = StubTransport(status: 503)
        let api = EdgeCasesApi(configuration: ClientConfiguration(
            baseURL: baseURL,
            transport: transport,
            middlewares: [RetryMiddleware(sleep: { _ in })]
        ))
        let input = OrderInput(total: Money(amount: 1, currency: "BRL"), lines: [OrderInputLines(sku: "A-1")])

        _ = try? await api.order.createOrder(body: input)
        let keys = transport.requests.map { $0.headers["Idempotency-Key"] }
        #expect(keys.count == 2)
        #expect(keys[0] != nil && keys[0] == keys[1])
        #expect(transport.requests.allSatisfy { $0.isIdempotent })

        _ = try? await api.order.createOrder(body: input, idempotencyKey: "outbox-1")
        #expect(transport.requests.suffix(2).map { $0.headers["Idempotency-Key"] } == ["outbox-1", "outbox-1"])
        #expect(keys[0] != transport.requests[2].headers["Idempotency-Key"])
    }

    @Test func aPayloadMissingARequiredNullableKeyReadsNil() throws {
        #expect(try MoldaJSON.decoder().decode(ListOrdersResponse.self, from: json(#"{"data":[]}"#)).nextCursor == nil)
    }

    @Test func unknownEnumValuesAndAnUnknownDiscriminatorDecode() throws {
        let source = orderJSON
            .replacingOccurrences(of: #""status":"placed""#, with: #""status":"lost""#)
            .replacingOccurrences(of: #"{"key":"ana@pix","method":"PixPayment"}"#, with: #"{"method":"Boleto","line":"123"}"#)
        let order = try decode(Order.self, source)

        #expect(order.status == .unknown("lost"))
        #expect(order.status.resolved == .draft, "x-fallback")
        #expect(order.payment == .unknown(["method": "Boleto", "line": "123"]))
        #expect(Validation.safeParse(order).issues == [
            ValidationIssue(path: ["status"], code: "invalid_value", params: ["values": "draft|placed|shipped"]),
        ])
        #expect(try decode([Priority].self, "[2, 9]") == [.value2, .unknown(9)])
        #expect(Priority.unknown(9).resolved == .value1)
    }

    @Test func patchWritesNullAndLeavesAbsentOut() async throws {
        let transport = StubTransport(body: orderJSON)
        let api = EdgeCasesApi(configuration: configuration(transport))
        let id = UUID(uuidString: "0F8FAD5B-D9CB-469F-A165-70867728950E")!

        _ = try await api.order.updateOrder(orderId: id, body: UpdateOrderBody(note: .null, priority: .value(.value3)))

        #expect(transport.request?.method == .patch)
        #expect(transport.request?.path == "/orders/0f8fad5b-d9cb-469f-a165-70867728950e")
        let sent = text(transport.request?.body)
        #expect(sent.contains(#""note":null"#))
        #expect(!sent.contains("total"), "an absent field is not sent")
        #expect(try JSONDecoder().decode(JSONValue.self, from: transport.request?.body ?? Data()) == ["note": nil, "priority": 3])

        let decoded = try decode(UpdateOrderBody.self, #"{"note":null}"#)
        #expect(decoded.note == .null)
        #expect(decoded.total == .absent)
        #expect(try encodedJSON(UpdateOrderBody()) == "{}")
    }

    @Test func aNullableQueryParameterIsAbsentNullOrAValue() async throws {
        let transport = StubTransport(body: #"{"data":[],"next_cursor":null}"#)
        let api = EdgeCasesApi(configuration: configuration(transport))

        let page = try await api.order.listOrders()
        _ = try await api.order.listOrders(status: .closed, nextCursor: .null)
        _ = try await api.order.listOrders(nextCursor: .value("c 1"))

        #expect(page.data.isEmpty)
        #expect(page.nextCursor == nil)
        #expect(transport.requests.map(\.queryString) == ["", "status=closed&next_cursor=null", "next_cursor=c%201"])
    }

    @Test func a422ReachesTheAppWithItsCatalogueCode() async throws {
        let transport = StubTransport(
            status: 422,
            body: #"{"status_code":422,"code":"order.invalid_total","message":"The total does not match","errors":[{"path":["lines",0,"quantity"],"code":"too_small","message":"At least 1"}],"limit":10}"#
        )
        let api = EdgeCasesApi(configuration: configuration(transport))
        let input = OrderInput(total: Money(amount: Decimal(string: "10.5")!, currency: "BRL"), lines: [OrderInputLines(sku: "A")], cardToken: "tok")

        let error = await moldaError { try await api.order.createOrder(body: input) }

        guard case .api(let apiError) = error else {
            Issue.record("expected an API error, got \(String(describing: error))")
            return
        }
        #expect(apiError.code == "order.invalid_total")
        #expect(apiError.fieldErrors.map(\.path) == ["lines.0.quantity"])
        #expect(apiError.metadata == ["limit": 10])
        #expect(CreateOrderErrorCode(error!) == .orderInvalidTotal)
        #expect(try JSONDecoder().decode(JSONValue.self, from: transport.request?.body ?? Data())
            == ["card_token": "tok", "lines": [["sku": "A"]], "total": ["amount": 10.5, "currency": "BRL"]])
    }

    @Test func aMultipartBodyCarriesAFileAndAText() async throws {
        let transport = StubTransport(status: 201, body: #"{"attachment_id":"e621e1f8-c36c-495a-93fc-0c247a3e6e5f","size_bytes":3}"#)
        let api = EdgeCasesApi(configuration: configuration(transport))

        let attachment = try await api.upload.uploadAttachment(body: UploadAttachmentBody(file: Data("abc".utf8), caption: "receipt"))

        #expect(attachment.sizeBytes == 3)
        let contentType = transport.request?.headers["content-type"] ?? ""
        #expect(contentType.hasPrefix("multipart/form-data; boundary="))
        let body = text(transport.request?.body)
        #expect(body.contains("Content-Disposition: form-data; name=\"file\"; filename=\"file\"\r\nContent-Type: application/octet-stream\r\n\r\nabc\r\n"))
        #expect(body.contains("Content-Disposition: form-data; name=\"caption\"\r\n\r\nreceipt\r\n"))
    }

    @Test func aTextAnswerAHeaderAndNoContent() async throws {
        let health = StubTransport(body: "ok", headers: ["content-type": "text/plain"])
        #expect(try await EdgeCasesApi(configuration: configuration(health)).default.health() == "ok")

        let cancel = StubTransport(status: 204)
        let id = UUID(uuidString: "0F8FAD5B-D9CB-469F-A165-70867728950E")!
        try await EdgeCasesApi(configuration: configuration(cancel)).order.postOrdersOrderIdCancel(orderId: id, xRequestId: "req-1")

        #expect(cancel.request?.path == "/orders/0f8fad5b-d9cb-469f-a165-70867728950e/cancel")
        #expect(cancel.request?.headers["X-Request-Id"] == "req-1")
        #expect(cancel.request?.isIdempotent == false)
    }

    @Test func aRequestBreakingItsRulesFailsBeforeTheNetwork() async throws {
        let transport = StubTransport(body: orderJSON)
        let api = EdgeCasesApi(configuration: configuration(transport, validateRequests: true))
        let id = UUID()

        let error = await moldaError {
            try await api.order.updateOrder(orderId: id, body: UpdateOrderBody(note: .value(String(repeating: "a", count: 501))))
        }

        guard case .validation(let issues) = error else {
            Issue.record("expected a validation error, got \(String(describing: error))")
            return
        }
        #expect(issues == [ValidationIssue(path: ["note"], code: "too_big", params: ["origin": "string", "maximum": "500", "inclusive": "true"])])
        #expect(transport.requests.isEmpty)
    }
}
