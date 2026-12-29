import Foundation
import MoldaRuntime
import Parity
import Testing

// The same scenarios as e2e/kotlin/.../ParityTest.kt, on the same fixture (fixtures/parity.yaml):
// both platforms must send and read the same bytes.
@Suite("parity.yaml")
struct ParityTests {
    private let invoiceJSON = #"{"invoice_id":"0f8fad5b-d9cb-469f-a165-70867728950e","amount":"19.90","assignee":null}"#

    @Test func aRequiredNullIsWrittenTheDefaultIsSentAndADecimalStringKeepsItsForm() async throws {
        let transport = StubTransport(status: 201, body: invoiceJSON)
        let api = ParityApi(configuration: configuration(transport))

        let invoice = try await api.invoice.createInvoice(body: InvoiceRequest(amount: Decimal(string: "19.90")!, assignee: nil))

        #expect(try JSONDecoder().decode(JSONValue.self, from: transport.request?.body ?? Data())
            == ["amount": "19.9", "assignee": nil, "currency": "BRL"])
        #expect(invoice.amount == Decimal(string: "19.9"))
        #expect(invoice.currency == "BRL", "the default applies when the key is missing")
        #expect(invoice.invoiceId == UUID(uuidString: "0F8FAD5B-D9CB-469F-A165-70867728950E"))
        #expect(try encodedJSON(invoice) == #"{"amount":"19.9","assignee":null,"currency":"BRL","invoice_id":"0f8fad5b-d9cb-469f-a165-70867728950e"}"#)
    }

    @Test func everyTwoHundredIsAnAnswerAndAThreeHundredIsNot() async throws {
        for status in [200, 201, 202] {
            let api = ParityApi(configuration: configuration(StubTransport(status: status, body: invoiceJSON)))
            let invoice = try await api.invoice.createInvoice(body: InvoiceRequest(amount: 1, assignee: nil))
            #expect(invoice.amount == Decimal(string: "19.9"), "status \(status)")
        }

        let redirect = ParityApi(configuration: configuration(StubTransport(status: 303)))
        let error = await moldaError { try await redirect.invoice.createInvoice(body: InvoiceRequest(amount: 1, assignee: nil)) }
        guard case .api(let apiError) = error else {
            Issue.record("expected an API error, got \(String(describing: error))")
            return
        }
        #expect(apiError.status == 303)
    }

    @Test func anInlineVariantIsPickedByItsOwnDiscriminatorValue() async throws {
        let transport = StubTransport(body: #"""
        [{"type":"created","invoice_id":"i-1"},{"type":"refunded","amount":"1.50"},{"type":"EventNote","text":"hi"},{"type":"voided"}]
        """#)
        let api = ParityApi(configuration: configuration(transport))

        let events = try await api.event.listEvents(above: Decimal(string: "0.10")!, priority: .valueMinus1)

        #expect(transport.request?.queryString == "above=0.1&priority=-1")
        #expect(events.count == 4)
        #expect(events[0] == .variant1(EventVariant1(type: .created, invoiceId: "i-1")))
        #expect(events[1] == .variant2(EventVariant2(type: .refunded, amount: Decimal(string: "1.5"))))
        #expect(events[2] == .note(EventNote(type: "EventNote", text: "hi")))
        #expect(events[3] == .unknown(["type": "voided"]))
    }

    @Test func enumCasesTakeTheModelNames() async throws {
        #expect(InvoiceStatus.knownCases == [.draft, .paid, .rawValueValue, .value2fa, .unknownValue, .aB, .aB7])
        #expect(InvoiceStatus.knownCases.map(\.rawValue) == ["draft", "paid", "raw", "2fa", "unknown", "a-b", "a_b"])
        #expect(Priority.knownCases == [.value1, .value2, .valueMinus1])

        let transport = StubTransport(status: 422, body: #"{"code":"unknown","message":"No"}"#)
        let api = ParityApi(configuration: configuration(transport))
        let error = await moldaError { try await api.invoice.createInvoice(body: InvoiceRequest(amount: 1, assignee: nil)) }
        #expect(CreateInvoiceErrorCode(error!) == .unknownValue)
    }

    @Test func aMultipartBodyHasAFileTextsAListADecimalAnEnumAndAJSONPart() async throws {
        let transport = StubTransport(status: 204)
        let api = ParityApi(configuration: configuration(transport))

        try await api.invoice.uploadReceipt(
            invoiceId: 7,
            body: UploadReceiptBody(
                file: Data("abc".utf8), caption: "receipt", tags: ["a", "b"], amount: Decimal(string: "12.30"),
                status: .paid, metadata: UploadReceiptBodyMetadata(source: "scan")
            )
        )

        let contentType = transport.request?.headers["content-type"] ?? ""
        let boundary = String(contentType.dropFirst("multipart/form-data; boundary=".count))
        #expect(contentType.hasPrefix("multipart/form-data; boundary="))
        #expect(text(transport.request?.body) == multipart(boundary: boundary))
        #expect(transport.request?.path == "/invoices/7/receipt")
    }

    @Test func aFormBodyLeavesNullOutAndRepeatsAList() async throws {
        let transport = StubTransport(status: 204)
        let api = ParityApi(configuration: configuration(transport))

        try await api.session.signIn(body: SignInBody(userName: "ana maria", remember: true, scopes: ["a", "b"], note: nil))

        #expect(transport.request?.headers["content-type"] == "application/x-www-form-urlencoded")
        #expect(text(transport.request?.body) == "user_name=ana%20maria&remember=true&scopes=a&scopes=b")
    }
}

/// What both platforms send for the receipt of `aMultipartBodyHas…`.
private func multipart(boundary: String) -> String {
    let part = { (name: String, headers: String, value: String) in
        "--\(boundary)\r\nContent-Disposition: form-data; name=\"\(name)\"\(headers)\r\n\r\n\(value)\r\n"
    }
    return part("file", "; filename=\"file\"\r\nContent-Type: application/octet-stream", "abc")
        + part("caption", "", "receipt") + part("tags", "", "a") + part("tags", "", "b")
        + part("amount", "", "12.3") + part("status", "", "paid")
        + part("metadata", "\r\nContent-Type: application/json", #"{"source":"scan"}"#)
        + "--\(boundary)--\r\n"
}
