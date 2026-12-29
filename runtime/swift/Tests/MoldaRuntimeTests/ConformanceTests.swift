import Foundation
import Testing
@testable import MoldaRuntime

// The cases in `molda/conformance`, which the Kotlin runtime reads too: a disagreement between
// the two runtimes is a failure here or there, named after the case.

/// `molda/conformance`, found from this file: three levels up is the package
/// (`molda/runtime/swift`), and the cases sit two levels above it.
private let conformanceDirectory = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .appendingPathComponent("../../conformance")
    .standardizedFileURL

private func load<Content: Decodable>(_ file: String, as type: Content.Type = Content.self) -> Content {
    let url = conformanceDirectory.appendingPathComponent(file)
    do {
        return try JSONDecoder().decode(Content.self, from: Data(contentsOf: url))
    } catch {
        fatalError("Cannot read \(url.path): \(error)")
    }
}

private struct Cases<Case: Decodable>: Decodable {
    var cases: [Case]
}

private let conformanceNow = DateTimeFormat.parse("2026-11-22T12:00:00.000Z")!

// MARK: - Validation

struct ValidationCase: Decodable, Sendable, CustomTestStringConvertible {
    struct Rules: Decodable, Sendable {
        var type: String
        var minLength: Int?
        var maxLength: Int?
        var pattern: String?
        var format: String?
        var minimum: Double?
        var maximum: Double?
        var exclusiveMinimum: Double?
        var exclusiveMaximum: Double?
        var multipleOf: Double?
        var minItems: Int?
        var maxItems: Int?
        var uniqueItems: Bool?
        var values: [JSONValue]?
        var items: Box?
    }

    /// `items` is a `Rules` inside a `Rules`.
    final class Box: Decodable, Sendable {
        let rules: Rules
        init(from decoder: any Decoder) throws { rules = try Rules(from: decoder) }
    }

    struct Issue: Decodable, Sendable {
        var path: [String]
        var code: String
        var params: [String: String]
    }

    var name: String
    var path: [String]
    var rules: Rules
    var value: JSONValue
    var issues: [Issue]

    var testDescription: String { name }
}

/// The case's value at the end of its path: each segment but the last is a nested `Validatable`.
private struct PathValue: Validatable {
    var segments: [String]
    var rules: ValidationCase.Rules
    var value: JSONValue

    func validate(into context: inout ValidationContext) {
        if segments.count > 1 {
            context.nested(PathValue(segments: Array(segments.dropFirst()), rules: rules, value: value), at: segments[0])
        } else {
            apply(rules, to: value, at: segments.first, in: &context)
        }
    }
}

private func apply(_ rules: ValidationCase.Rules, to value: JSONValue, at key: String?, in context: inout ValidationContext) {
    switch rules.type {
    case "string":
        let format = rules.format.map { name -> StringFormat in
            guard let format = StringFormat(openAPIName: name) else { fatalError("No check for format \(name)") }
            return format
        }
        context.string(
            value.stringValue, at: key, minLength: rules.minLength, maxLength: rules.maxLength,
            pattern: rules.pattern, format: format
        )
    case "number":
        context.number(
            value.doubleValue, at: key, minimum: rules.minimum, maximum: rules.maximum,
            exclusiveMinimum: rules.exclusiveMinimum, exclusiveMaximum: rules.exclusiveMaximum, multipleOf: rules.multipleOf
        )
    case "integer":
        func whole(_ number: Double?) -> Int64? { number.map { Int64(exactly: $0)! } }
        context.integer(
            whole(value.doubleValue), at: key, minimum: whole(rules.minimum), maximum: whole(rules.maximum),
            exclusiveMinimum: whole(rules.exclusiveMinimum), exclusiveMaximum: whole(rules.exclusiveMaximum),
            multipleOf: whole(rules.multipleOf)
        )
    case "array":
        let elements = value.arrayValue
        context.array(
            elements, at: key, minItems: rules.minItems, maxItems: rules.maxItems, uniqueItems: rules.uniqueItems ?? false
        )
        if let items = rules.items?.rules {
            context.each(elements, at: key) { context, element in apply(items, to: element, at: nil, in: &context) }
        }
    case "enum":
        let values = rules.values ?? []
        if values.allSatisfy({ $0.stringValue != nil }) {
            #expect(values.compactMap(\.stringValue) == PetStatus.knownRawValues, "string enum cases are PetStatus's")
            context.known(value.stringValue.map { PetStatus(rawValue: $0) }, at: key)
        } else {
            #expect(values.compactMap(\.integerValue) == ConformancePriority.knownRawValues, "integer enum cases are ConformancePriority's")
            context.known(value.integerValue.map { ConformancePriority(rawValue: $0) }, at: key)
        }
    default:
        Issue.record("Unknown rule type \(rules.type)")
    }
}

/// The integer enum of the cases: `1|2|3`.
enum ConformancePriority: OpenEnum {
    case low, medium, high
    case unknown(Int)

    static let knownCases: [ConformancePriority] = [.low, .medium, .high]

    var rawValue: Int {
        switch self {
        case .low: 1
        case .medium: 2
        case .high: 3
        case .unknown(let rawValue): rawValue
        }
    }

    var labelKey: String {
        switch self {
        case .low: "conformance.enums.ConformancePriority.low"
        case .medium: "conformance.enums.ConformancePriority.medium"
        case .high: "conformance.enums.ConformancePriority.high"
        case .unknown: OpenEnumLabel.unknownKey
        }
    }
}

struct FormCases: Decodable {
    struct ContentTypes: Decodable {
        var form: String
        var multipart: String
    }

    struct Field: Decodable, Sendable {
        var name: String
        var value: JSONValue?
        var type: String?
        var absent: Bool?
    }

    struct Form: Decodable, Sendable, CustomTestStringConvertible {
        var name: String
        var fields: [Field]
        var body: String
        var testDescription: String { name }
    }

    struct Multipart: Decodable, Sendable, CustomTestStringConvertible {
        var name: String
        var boundary: String
        var parts: [Field]
        var body: String
        var testDescription: String { name }
    }

    var contentType: ContentTypes
    var form: [Form]
    var multipart: [Multipart]
}

private let formCases = load("form.json", as: FormCases.self)

private let validationCases = load("validation.json", as: Cases<ValidationCase>.self).cases
private let bytesCases = load("bytes.json", as: ConformanceTests.BytesCases.self)

/// The bytes a case writes in hex: `00ff10`.
private func bytes(hex: String) -> Data {
    var data = Data()
    var index = hex.startIndex
    while index < hex.endIndex {
        let next = hex.index(index, offsetBy: 2)
        data.append(UInt8(hex[index..<next], radix: 16)!)
        index = next
    }
    return data
}

@Suite("Conformance")
struct ConformanceTests {
    @Test("validation.json", arguments: validationCases)
    func validation(_ conformanceCase: ValidationCase) {
        let found = Validation.issues(of: PathValue(segments: conformanceCase.path, rules: conformanceCase.rules, value: conformanceCase.value))
        let expected = conformanceCase.issues.map { ValidationIssue(path: $0.path, code: $0.code, params: $0.params) }
        #expect(found == expected, "\(conformanceCase.name)")
    }

    // MARK: Query

    struct QueryCase: Decodable, Sendable, CustomTestStringConvertible {
        struct Parameter: Decodable, Sendable {
            var name: String
            var value: JSONValue?
            var type: String?
            var absent: Bool?
        }

        var name: String
        var parameters: [Parameter]
        var query: String

        var testDescription: String { name }
    }

    @Test("query.json", arguments: load("query.json", as: Cases<QueryCase>.self).cases)
    func query(_ conformanceCase: QueryCase) {
        var request = HTTPRequest(method: .get, path: "/")
        for parameter in conformanceCase.parameters {
            if parameter.absent == true {
                request.appendQuery(parameter.name, nil as String?)
                continue
            }
            let value = parameter.value ?? .null
            if value.isNull {
                request.appendQuery(parameter.name, Field<String>.null)
            } else if let elements = value.arrayValue {
                request.appendQuery(parameter.name, elements.map { text(of: $0, type: parameter.type) })
            } else {
                request.appendQuery(parameter.name, text(of: value, type: parameter.type))
            }
        }
        #expect(request.queryString == conformanceCase.query, "\(conformanceCase.name)")
    }

    /// The value as generated code would hand it over: through the `queryValue` of its type.
    private func text(of value: JSONValue, type: String?) -> String {
        switch type {
        case "integer": HTTPRequest.queryValue(value.integerValue ?? Int(exactly: value.doubleValue!)!)
        case "number": HTTPRequest.queryValue(value.doubleValue!)
        case "boolean": HTTPRequest.queryValue(value.boolValue!)
        case "date-time": HTTPRequest.queryValue(DateTimeFormat.parse(value.stringValue!)!)
        case "decimal": HTTPRequest.queryValue(DecimalParsing.decimal(from: value.stringValue!)!)
        case "bytes": HTTPRequest.queryValue(bytes(hex: value.stringValue!))
        default: value.stringValue!
        }
    }

    // MARK: Bytes

    struct BytesCases: Decodable {
        struct Coded: Decodable, Sendable, CustomTestStringConvertible {
            var name: String
            var hex: String
            var json: String

            var testDescription: String { name }
        }

        struct Invalid: Decodable, Sendable, CustomTestStringConvertible {
            var name: String
            var json: String

            var testDescription: String { name }
        }

        var json: [Coded]
        var invalid: [Invalid]
    }

    @Test("bytes.json: json", arguments: bytesCases.json)
    func bytesJSON(_ conformanceCase: BytesCases.Coded) throws {
        let data = bytes(hex: conformanceCase.hex)
        let written = try MoldaJSON.encoder().encode(WireFormatted<Base64Format>(data))
        #expect(String(decoding: written, as: UTF8.self) == conformanceCase.json, "\(conformanceCase.name)")
        let read = try MoldaJSON.decoder().decode(WireFormatted<Base64Format>.self, from: Data(conformanceCase.json.utf8))
        #expect(read.value == data, "\(conformanceCase.name)")
    }

    @Test("bytes.json: invalid", arguments: bytesCases.invalid)
    func bytesInvalid(_ conformanceCase: BytesCases.Invalid) {
        #expect(throws: DecodingError.self, "\(conformanceCase.name)") {
            try MoldaJSON.decoder().decode(WireFormatted<Base64Format>.self, from: Data(conformanceCase.json.utf8))
        }
    }

    // MARK: Forms


    /// A field as generated code hands it over: absent and `null` are both `nil`, a list is `[String]`.
    private func handOver(_ field: FormCases.Field, text: (String, String?) -> Void, list: (String, [String]?) -> Void) {
        let value = field.absent == true ? JSONValue.null : (field.value ?? .null)
        if value.isNull {
            text(field.name, nil)
        } else if let elements = value.arrayValue {
            list(field.name, elements.map { self.text(of: $0, type: field.type) })
        } else {
            text(field.name, self.text(of: value, type: field.type))
        }
    }

    @Test("form.json: form", arguments: formCases.form)
    func formURLEncoded(_ conformanceCase: FormCases.Form) {
        var form = FormURLEncodedBody()
        for field in conformanceCase.fields {
            handOver(field, text: { form.append($0, $1) }, list: { form.append($0, $1) })
        }
        var request = HTTPRequest(method: .post, path: "/")
        request.setBody(form)
        #expect(String(decoding: request.body ?? Data(), as: UTF8.self) == conformanceCase.body, "\(conformanceCase.name)")
        #expect(request.headers["content-type"] == formCases.contentType.form)
    }

    @Test("form.json: multipart", arguments: formCases.multipart)
    func multipart(_ conformanceCase: FormCases.Multipart) {
        var form = MultipartFormData(boundary: conformanceCase.boundary)
        for part in conformanceCase.parts {
            handOver(part, text: { form.append($0, $1) }, list: { form.append($0, $1) })
        }
        var request = HTTPRequest(method: .post, path: "/")
        request.setBody(form)
        #expect(String(decoding: request.body ?? Data(), as: UTF8.self) == conformanceCase.body, "\(conformanceCase.name)")
        #expect(request.headers["content-type"] == formCases.contentType.multipart)
    }

    // MARK: Date-time

    struct DateTimeCases: Decodable {
        struct Parse: Decodable, Sendable, CustomTestStringConvertible {
            var name: String
            var text: String
            var epochMilliseconds: Int64?
            var error: Bool?
            var testDescription: String { name }
        }

        struct Write: Decodable, Sendable, CustomTestStringConvertible {
            var name: String
            var epochMilliseconds: Int64
            var text: String
            var testDescription: String { name }
        }

        struct Normalize: Decodable, Sendable, CustomTestStringConvertible {
            var name: String
            var text: String
            var written: String
            var testDescription: String { name }
        }

        var parse: [Parse]
        var write: [Write]
        var normalize: [Normalize]
    }

    private static let dateTimeCases = load("datetime.json", as: DateTimeCases.self)

    @Test("datetime.json parse", arguments: dateTimeCases.parse)
    func dateTimeParse(_ conformanceCase: DateTimeCases.Parse) {
        let date = DateTimeFormat.parse(conformanceCase.text)
        if conformanceCase.error == true {
            #expect(date == nil, "\(conformanceCase.name): \(conformanceCase.text) must not parse")
        } else {
            #expect(date.map(DateTimeFormat.epochMilliseconds(of:)) == conformanceCase.epochMilliseconds, "\(conformanceCase.name)")
        }
    }

    @Test("datetime.json write", arguments: dateTimeCases.write)
    func dateTimeWrite(_ conformanceCase: DateTimeCases.Write) {
        let date = Date(timeIntervalSince1970: Double(conformanceCase.epochMilliseconds) / 1000)
        #expect(DateTimeFormat.string(from: date) == conformanceCase.text, "\(conformanceCase.name)")
    }

    @Test("datetime.json normalize", arguments: dateTimeCases.normalize)
    func dateTimeNormalize(_ conformanceCase: DateTimeCases.Normalize) {
        #expect(DateTimeFormat.parse(conformanceCase.text).map(DateTimeFormat.string(from:)) == conformanceCase.written, "\(conformanceCase.name)")
    }

    // MARK: Error body

    struct ErrorBodyCase: Decodable, Sendable, CustomTestStringConvertible {
        struct Expected: Decodable, Sendable {
            struct ExpectedFieldError: Decodable, Sendable {
                var path: String
                var code: String
                var message: String
            }

            var status: Int
            var code: String?
            var message: String
            var fieldErrors: [ExpectedFieldError]
            var metadata: [String: JSONValue]
            var retryAfterSeconds: Double?
            var isUnexpected: Bool
        }

        var name: String
        var status: Int
        var headers: [String: String]
        var body: String
        var error: Expected

        var testDescription: String { name }
    }

    @Test("error-body.json", arguments: load("error-body.json", as: Cases<ErrorBodyCase>.self).cases)
    func errorBody(_ conformanceCase: ErrorBodyCase) {
        var headers = HTTPHeaders()
        for (name, value) in conformanceCase.headers { headers.add(value, for: name) }
        let error = ApiError(
            response: HTTPResponse(status: conformanceCase.status, headers: headers, body: Data(conformanceCase.body.utf8)),
            now: conformanceNow
        )
        let expected = conformanceCase.error
        let name = conformanceCase.name
        #expect(error.status == expected.status, "\(name): status")
        #expect(error.code == expected.code, "\(name): code")
        #expect(error.message == expected.message, "\(name): message")
        #expect(error.fieldErrors == expected.fieldErrors.map { FieldError(path: $0.path, code: $0.code, message: $0.message) }, "\(name): fieldErrors")
        #expect(error.metadata == expected.metadata, "\(name): metadata")
        #expect(error.retryAfter == expected.retryAfterSeconds.map { .milliseconds(Int64($0 * 1000)) }, "\(name): retryAfter")
        #expect(error.isUnexpected == expected.isUnexpected, "\(name): isUnexpected")
        #expect(MoldaError.api(error).isUnexpected == expected.isUnexpected, "\(name): MoldaError.isUnexpected")
    }

    // MARK: Retry

    struct RetryCase: Decodable, Sendable, CustomTestStringConvertible {
        struct Outcome: Decodable, Sendable {
            var kind: String
            var status: Int?
            var retryAfter: String?
        }

        var name: String
        var method: String
        var idempotent: Bool?
        var outcome: Outcome
        var attempt: Int
        var retry: Bool
        var waitMilliseconds: Int64?

        var testDescription: String { name }
    }

    @Test("retry.json", arguments: load("retry.json", as: Cases<RetryCase>.self).cases)
    func retry(_ conformanceCase: RetryCase) {
        let method = HTTPMethod(rawValue: conformanceCase.method)!
        let request = HTTPRequest(method: method, path: "/", isIdempotent: conformanceCase.idempotent)
        let outcome: RetryMiddleware.Outcome
        switch conformanceCase.outcome.kind {
        case "networkFailure": outcome = .networkFailure
        case "cancelled": outcome = .cancelled
        default:
            var headers = HTTPHeaders()
            if let retryAfter = conformanceCase.outcome.retryAfter { headers["retry-after"] = retryAfter }
            outcome = .response(HTTPResponse(status: conformanceCase.outcome.status!, headers: headers))
        }
        let wait = RetryMiddleware().retryWait(for: request, after: outcome, attempt: conformanceCase.attempt, now: conformanceNow)
        #expect((wait != nil) == conformanceCase.retry, "\(conformanceCase.name): retry")
        #expect(wait == conformanceCase.waitMilliseconds.map { .milliseconds($0) }, "\(conformanceCase.name): wait")
    }

    // MARK: Messages and fields

    struct MessageCase: Decodable, Sendable, CustomTestStringConvertible {
        struct Issue: Decodable, Sendable {
            var code: String
            var params: [String: String]
        }

        var name: String
        var issue: Issue
        var messageKey: String

        var testDescription: String { name }
    }

    @Test("messages.json", arguments: load("messages.json", as: Cases<MessageCase>.self).cases)
    func messages(_ conformanceCase: MessageCase) {
        let issue = ValidationIssue(path: ["value"], code: conformanceCase.issue.code, params: conformanceCase.issue.params)
        #expect(issue.messageKey == conformanceCase.messageKey, "\(conformanceCase.name)")
    }

    struct FieldCases: Decodable, Sendable {
        struct Issue: Decodable, Sendable {
            var path: [String]
            var code: String
        }

        struct OnlyCase: Decodable, Sendable, CustomTestStringConvertible {
            var name: String
            var only: [String]
            var kept: [[String]]
            var testDescription: String { name }
        }

        struct ForCase: Decodable, Sendable, CustomTestStringConvertible {
            var name: String
            var path: String
            var issues: [[String]]
            var testDescription: String { name }
        }

        var issues: [Issue]
        var only: [OnlyCase]
        var `for`: [ForCase]
        var byField: [String: Int]

        var validationIssues: [ValidationIssue] {
            issues.map { ValidationIssue(path: $0.path, code: $0.code) }
        }
    }

    @Test("fields.json: only", arguments: fieldCases.only)
    func fieldsOnly(_ conformanceCase: FieldCases.OnlyCase) {
        #expect(fieldCases.validationIssues.only(conformanceCase.only).map(\.path) == conformanceCase.kept, "\(conformanceCase.name)")
    }

    @Test("fields.json: for", arguments: fieldCases.for)
    func fieldsFor(_ conformanceCase: FieldCases.ForCase) {
        #expect(fieldCases.validationIssues.issues(for: conformanceCase.path).map(\.path) == conformanceCase.issues, "\(conformanceCase.name)")
    }

    @Test("fields.json: byField")
    func fieldsByField() {
        #expect(fieldCases.validationIssues.byField.mapValues(\.count) == fieldCases.byField)
    }
}

private let fieldCases = load("fields.json", as: ConformanceTests.FieldCases.self)
