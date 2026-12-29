import EdgeCases
import Foundation
import MoldaRuntime
import Parity
import Petstore
import Testing

// Labels, native-ui options, validation by field and file progress, run against the generated clients
// (edge-cases.yaml as EdgeCases, parity.yaml as Parity, petstore.yaml as Petstore). The label keys are
// molda/conformance/labels.json, the cases the Kotlin gate reads too.

/// `molda/conformance`, from the copy of this file in e2e/swift/.work/Tests/BehaviourTests.
private let conformanceDirectory = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .appendingPathComponent("../../../conformance")
    .standardizedFileURL

struct LabelCase: Decodable, Sendable, CustomTestStringConvertible {
    var name: String
    var fixture: String
    var type: String
    var value: JSONValue
    var labelKey: String
    var optionId: String?
    var resolvedLabelKey: String?

    var testDescription: String { name }
}

private struct LabelCases: Decodable {
    var unknownKey: String
    var cases: [LabelCase]
}

private let labelCases: LabelCases = {
    let url = conformanceDirectory.appendingPathComponent("labels.json")
    do {
        return try JSONDecoder().decode(LabelCases.self, from: Data(contentsOf: url))
    } catch {
        fatalError("Cannot read \(url.path): \(error)")
    }
}()

/// What a case reads off one generated value.
private struct Labelled: Equatable {
    var labelKey: String
    var optionId: String?
    var optionReadsBack: Bool
    var resolvedLabelKey: String?
}

private func labelled<Value: OpenEnum>(_ type: Value.Type, _ value: JSONValue, resolved: ((Value) -> Value)? = nil) throws -> Labelled {
    let decoded = try MoldaJSON.decoder().decode(Value.self, from: MoldaJSON.encoder().encode(value))
    return Labelled(
        labelKey: decoded.labelKey,
        optionId: decoded.option.id,
        optionReadsBack: Value(optionId: decoded.option.id) == decoded,
        resolvedLabelKey: resolved.map { $0(decoded).labelKey }
    )
}

private func labelled(_ conformanceCase: LabelCase) throws -> Labelled? {
    switch (conformanceCase.fixture, conformanceCase.type) {
    case ("EdgeCases", "OrderStatus"): try labelled(EdgeCases.OrderStatus.self, conformanceCase.value) { $0.resolved }
    case ("EdgeCases", "Priority"): try labelled(EdgeCases.Priority.self, conformanceCase.value) { $0.resolved }
    case ("EdgeCases", "ListOrdersStatus"): try labelled(ListOrdersStatus.self, conformanceCase.value)
    case ("EdgeCases", "CreateOrderErrorCode"): try labelled(CreateOrderErrorCode.self, conformanceCase.value)
    case ("Parity", "InvoiceStatus"): try labelled(InvoiceStatus.self, conformanceCase.value)
    case ("Parity", "Priority"): try labelled(Parity.Priority.self, conformanceCase.value)
    default: nil
    }
}

@Suite("Enum labels (conformance/labels.json)")
struct LabelConformanceTests {
    @Test("labels.json", arguments: labelCases.cases)
    func labelKeys(_ conformanceCase: LabelCase) throws {
        let found = try #require(try labelled(conformanceCase), "no generated type for \(conformanceCase.fixture).\(conformanceCase.type)")
        #expect(found.labelKey == conformanceCase.labelKey)
        if let optionId = conformanceCase.optionId {
            #expect(found.optionId == optionId)
            #expect(found.optionReadsBack)
        }
        if let resolvedLabelKey = conformanceCase.resolvedLabelKey {
            #expect(found.resolvedLabelKey == resolvedLabelKey)
        }
    }

    @Test func theNeutralKeyIsTheRuntimes() {
        #expect(labelCases.unknownKey == OpenEnumLabel.unknownKey)
    }
}

/// native-ui's `TurySelectOption(id:label:)` as the app builds it; native-ui itself is not a
/// dependency of the generated module.
private struct SelectOption: Equatable {
    var id: String
    var label: String
}

@Suite("native-ui options")
struct NativeUIOptionTests {
    let words = ["order.enums.OrderStatus.draft": "Rascunho", "order.enums.OrderStatus.shipped": "Enviado", OpenEnumLabel.unknownKey: "Outro"]

    @Test func everyKnownValueIsAnOptionInTheDocumentsOrder() {
        #expect(EdgeCases.OrderStatus.options.map(\.id) == ["draft", "placed", "shipped"])
        #expect(EdgeCases.OrderStatus.options.map(\.value) == EdgeCases.OrderStatus.knownCases)
        #expect(EdgeCases.OrderStatus.options.map(\.labelKey) == EdgeCases.OrderStatus.knownCases.map(\.labelKey))
        #expect(EdgeCases.Priority.options.map(\.id) == ["1", "2", "3"])
        #expect(InvoiceStatus.options.map(\.id) == ["draft", "paid", "raw", "2fa", "unknown", "a-b", "a_b"])
    }

    @Test func aSelectIsBuiltFromTheAppsWords() {
        let options = EdgeCases.OrderStatus.options.map { SelectOption(id: $0.id, label: $0.label { words[$0] }) }
        #expect(options == [SelectOption(id: "draft", label: "Rascunho"), SelectOption(id: "placed", label: "placed"), SelectOption(id: "shipped", label: "Enviado")])
    }

    @Test func anUnknownValueRendersWithTheNeutralLabel() throws {
        let returned = try decode(EdgeCases.OrderStatus.self, #""returned""#)
        let options = EdgeCases.OrderStatus.options(including: returned)
        #expect(options.map(\.id) == ["draft", "placed", "shipped", "returned"])
        #expect(options.last?.label { words[$0] } == "Outro")
        #expect(returned.label { words[$0] } == "Outro")
        #expect(EdgeCases.OrderStatus(optionId: "returned") == returned)
        #expect(EdgeCases.Priority(optionId: "two") == nil)
        #expect(EdgeCases.Priority(optionId: "9") == .unknown(9))
        #expect(Parity.Priority(optionId: "-1") == .valueMinus1)
    }

    @Test func aDeprecatedEnumStillHasItsOptions() {
        #expect(InvoiceChannel.options.map(\.labelKey) == ["invoice.enums.InvoiceChannel.email", "invoice.enums.InvoiceChannel.paper"])
    }
}

@Suite("Validation by field")
struct ValidationByFieldTests {
    let input = OrderInput(total: Money(amount: 10, currency: "R$"), lines: [])

    @Test func aStepIsJudgedByItsOwnFields() {
        #expect(Validation.safeParse(input, only: ["lines"]).isSuccess)
        #expect(Validation.safeParse(input, only: ["total"]).issues.map(\.dottedPath) == ["total.currency"])
        #expect(throws: ValidationError.self) { try Validation.parse(input, only: ["total.currency"]) }
    }

    @Test func aFieldShowsItsIssuesByMessageKey() {
        let result = Validation.safeParse(input)
        #expect(result.issues(for: "total.currency").map(\.messageKey) == ["too_small"])
        #expect(result.issues(for: "total").isEmpty)
        #expect(result.issues.byField.keys.sorted() == ["total.currency"])
    }

    @Test func aRequestTheClientRefusesCarriesTheSameKeys() async {
        let transport = StubTransport()
        let api = EdgeCasesApi(configuration: configuration(transport, validateRequests: true))
        let error = await moldaError { try await api.order.createOrder(body: input) }
        guard case .validation(let issues)? = error else {
            Issue.record("expected a validation error, got \(String(describing: error))")
            return
        }
        #expect(issues.issues(for: "total.currency").map(\.messageKey) == ["too_small"])
        #expect(transport.requests.isEmpty)
    }
}

/// Reports a transport tells, in order.
final class ProgressReports: @unchecked Sendable {
    private let lock = NSLock()
    private var reports: [TransferProgress] = []

    func record(_ progress: TransferProgress) {
        lock.withLock { reports.append(progress) }
    }

    var all: [TransferProgress] { lock.withLock { reports } }
}

/// A transport that tells the request's handler the body went up and the answer came down, as
/// `URLSessionTransport` does, and answers `body`.
final class ProgressTransport: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var sent: [HTTPRequest] = []
    private let status: Int
    private let body: Data
    private let contentType: String

    init(status: Int = 200, body: Data, contentType: String) {
        self.status = status
        self.body = body
        self.contentType = contentType
    }

    func send(_ request: HTTPRequest) async throws -> HTTPResponse {
        lock.withLock { sent.append(request) }
        let size = Int64(request.body?.count ?? 0)
        if size > 0 {
            request.progress?(TransferProgress(direction: .upload, completedBytes: size / 2, totalBytes: size))
            request.progress?(TransferProgress(direction: .upload, completedBytes: size, totalBytes: size))
        }
        request.progress?(TransferProgress(direction: .download, completedBytes: Int64(body.count), totalBytes: Int64(body.count)))
        return HTTPResponse(status: status, headers: ["content-type": contentType], body: body)
    }

    var request: HTTPRequest? { lock.withLock { sent.last } }
}

@Suite("File progress")
struct FileProgressTests {
    @Test func anUploadHandsItsHandlerToTheTransport() async throws {
        let reports = ProgressReports()
        let transport = ProgressTransport(body: Data(#"{"attachment_id":"0f8fad5b-d9cb-469f-a165-70867728950e","size_bytes":4}"#.utf8), contentType: "application/json")
        let api = EdgeCasesApi(configuration: ClientConfiguration(baseURL: baseURL, transport: transport))

        let attachment = try await api.upload.uploadAttachment(body: UploadAttachmentBody(file: Data([1, 2, 3, 4]), caption: "receipt")) { reports.record($0) }

        #expect(attachment.sizeBytes == 4)
        let uploads = reports.all.filter { $0.direction == .upload }
        let size = Int64(transport.request?.body?.count ?? 0)
        #expect(size > 4)
        #expect(uploads.map(\.completedBytes) == [size / 2, size])
        #expect(uploads.last?.fractionCompleted == 1)
    }

    @Test func aDownloadIsTheRawBytesAndReportsComingDown() async throws {
        let file = Data((0..<300).map { UInt8($0 % 256) })
        let reports = ProgressReports()
        let transport = ProgressTransport(body: file, contentType: "application/octet-stream")
        let api = EdgeCasesApi(configuration: ClientConfiguration(baseURL: baseURL, transport: transport))

        let downloaded = try await api.upload.downloadAttachment(attachmentId: "a1", progress: { reports.record($0) })

        #expect(downloaded == file)
        #expect(reports.all == [TransferProgress(direction: .download, completedBytes: 300, totalBytes: 300)])
        #expect(transport.request?.path == "/uploads/a1/content")
    }

    @Test func aBinaryBodyTakesAHandlerAndAJsonCallDoesNot() async throws {
        let reports = ProgressReports()
        let transport = ProgressTransport(body: Data(#"{"code":200}"#.utf8), contentType: "application/json")
        let api = PetstoreApi(configuration: ClientConfiguration(baseURL: baseURL, transport: transport))

        _ = try await api.pet.uploadFile(petId: 7, body: Data([9, 9]), progress: { reports.record($0) })

        #expect(reports.all.filter { $0.direction == .upload }.map(\.completedBytes) == [1, 2])
        // Without a handler the request carries none, and the first handler hears nothing more.
        // (Which operations take `progress:` at all, the parity gate holds against the model.)
        let told = reports.all.count
        _ = try await api.pet.uploadFile(petId: 7, body: Data([9, 9]))
        #expect(transport.request?.progress == nil)
        #expect(reports.all.count == told)
    }
}
