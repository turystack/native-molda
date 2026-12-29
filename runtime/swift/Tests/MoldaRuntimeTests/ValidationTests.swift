import Foundation
import Testing
@testable import MoldaRuntime

struct Owner: Validatable {
    var email: String
    func validate(into context: inout ValidationContext) {
        context.string(email, at: "email", format: .email)
    }
}

struct Cat: Validatable {
    var name: String
    var nickname: Field<String> = .absent
    var age: Int?
    var owner: Owner?
    var friends: [Owner] = []
    var tags: [String] = []
    var status: PetStatus = .available

    func validate(into context: inout ValidationContext) {
        context.string(name, at: "name", minLength: 1, maxLength: 5)
        context.string(nickname.value, at: "nickname", minLength: 2)
        context.integer(age, at: "age", minimum: 0, maximum: 30)
        context.nested(owner, at: "owner")
        context.nested(friends, at: "friends")
        context.array(tags, at: "tags", maxItems: 3, uniqueItems: true)
        context.each(tags, at: "tags") { context, tag in context.string(tag, minLength: 2) }
        context.known(status, at: "status")
    }
}

private func issues(_ body: (inout ValidationContext) -> Void) -> [ValidationIssue] {
    var context = ValidationContext()
    body(&context)
    return context.issues
}

@Suite("Validation")
struct ValidationTests {
    // MARK: Strings

    @Test func stringLengthIsTooSmallAndTooBig() {
        #expect(issues { $0.string("", at: "name", minLength: 1) } == [
            ValidationIssue(path: ["name"], code: "too_small", params: ["origin": "string", "minimum": "1", "inclusive": "true"]),
        ])
        #expect(issues { $0.string("abcdef", at: "name", maxLength: 5) } == [
            ValidationIssue(path: ["name"], code: "too_big", params: ["origin": "string", "maximum": "5", "inclusive": "true"]),
        ])
        #expect(issues { $0.string("abc", at: "name", minLength: 3, maxLength: 3) }.isEmpty)
    }

    @Test func lengthCountsUTF16LikeJavaScript() {
        // "😀" is one Character, two UTF-16 units: Zod and Kotlin both count 2.
        #expect(issues { $0.string("😀", maxLength: 1) }.count == 1)
        #expect(issues { $0.string("😀", maxLength: 2) }.isEmpty)
    }

    @Test func patternIsRegexFoundAnywhere() {
        #expect(issues { $0.string("abc", at: "code", pattern: "^[0-9]+$") } == [
            ValidationIssue(path: ["code"], code: "invalid_format", params: ["format": "regex", "origin": "string", "pattern": "^[0-9]+$"]),
        ])
        #expect(issues { $0.string("ab12", pattern: "[0-9]") }.isEmpty)
        #expect(issues { $0.string("ab", pattern: "(") }.count == 1)
    }

    @Test(arguments: [
        (StringFormat.email, "ana@example.com", "email"),
        (.uuid, "123e4567-e89b-42d3-a456-426614174000", "uuid"),
        (.uri, "https://example.com/a?b=c", "url"),
        (.date, "2024-02-29", "date"),
        (.dateTime, "2024-02-29T10:00:00.123+03:00", "datetime"),
    ])
    func formatsAcceptValidText(_ format: StringFormat, _ text: String, _ name: String) {
        #expect(format.issueName == name)
        #expect(issues { $0.string(text, format: format) }.isEmpty)
    }

    @Test(arguments: [
        (StringFormat.email, "ana@example"), (.email, ".ana@example.com"), (.email, "ana..b@example.com"), (.email, "ana"),
        (.uuid, "123e4567-e89b-02d3-a456-426614174000"), (.uuid, "not-a-uuid"), (.uuid, "123e4567e89b42d3a456426614174000"),
        (.uri, "example.com"), (.uri, "not a url"),
        (.date, "2023-02-29"), (.date, "2024-02-29T00:00:00Z"),
        (.dateTime, "2024-02-29"), (.dateTime, "2024-02-29T10:00:00"),
    ])
    func formatsRejectInvalidText(_ format: StringFormat, _ text: String) {
        #expect(issues { $0.string(text, at: "value", format: format) } == [
            ValidationIssue(path: ["value"], code: "invalid_format", params: ["format": format.issueName, "origin": "string"]),
        ])
    }

    // MARK: Numbers

    @Test func numberBoundsInclusiveAndExclusive() {
        #expect(issues { $0.number(-1.0, at: "price", minimum: 0) } == [
            ValidationIssue(path: ["price"], code: "too_small", params: ["origin": "number", "minimum": "0", "inclusive": "true"]),
        ])
        #expect(issues { $0.number(0.0, at: "price", exclusiveMinimum: 0) } == [
            ValidationIssue(path: ["price"], code: "too_small", params: ["origin": "number", "minimum": "0", "inclusive": "false"]),
        ])
        #expect(issues { $0.number(10.5, at: "price", maximum: 10.25) } == [
            ValidationIssue(path: ["price"], code: "too_big", params: ["origin": "number", "maximum": "10.25", "inclusive": "true"]),
        ])
        #expect(issues { $0.number(Float(10), at: "price", exclusiveMaximum: 10) } == [
            ValidationIssue(path: ["price"], code: "too_big", params: ["origin": "number", "maximum": "10", "inclusive": "false"]),
        ])
        #expect(issues { $0.number(5.0, minimum: 5, maximum: 5) }.isEmpty)
    }

    @Test func numberMultipleOfIsExactForDecimalSteps() {
        #expect(issues { $0.number(0.3, multipleOf: 0.1) }.isEmpty)
        #expect(issues { $0.number(19.99, multipleOf: 0.01) }.isEmpty)
        #expect(issues { $0.number(0.35, at: "step", multipleOf: 0.1) } == [
            ValidationIssue(path: ["step"], code: "not_multiple_of", params: ["divisor": "0.1", "origin": "number"]),
        ])
    }

    @Test func numberRejectsNaNAndInfinity() {
        #expect(issues { $0.number(Double.nan, at: "x") } == [ValidationIssue(path: ["x"], code: "invalid_type", params: ["expected": "number"])])
        #expect(issues { $0.number(Double.infinity) }.first?.code == "invalid_type")
    }

    @Test func decimalNumbersCompareExactly() {
        let amount = Decimal(string: "10.005")!
        #expect(issues { $0.number(amount, at: "amount", maximum: Decimal(string: "10.004")!) } == [
            ValidationIssue(path: ["amount"], code: "too_big", params: ["origin": "number", "maximum": "10.004", "inclusive": "true"]),
        ])
        #expect(issues { $0.number(amount, multipleOf: Decimal(string: "0.005")!) }.isEmpty)
        #expect(issues { $0.number(amount, at: "amount", multipleOf: Decimal(string: "0.01")!) } == [
            ValidationIssue(path: ["amount"], code: "not_multiple_of", params: ["divisor": "0.01", "origin": "number"]),
        ])
    }

    @Test func integerBoundsAndMultipleOf() {
        #expect(issues { $0.integer(Int32(-1), at: "age", minimum: 0) } == [
            ValidationIssue(path: ["age"], code: "too_small", params: ["origin": "number", "minimum": "0", "inclusive": "true"]),
        ])
        #expect(issues { $0.integer(Int64(100), at: "age", exclusiveMaximum: 100) } == [
            ValidationIssue(path: ["age"], code: "too_big", params: ["origin": "number", "maximum": "100", "inclusive": "false"]),
        ])
        #expect(issues { $0.integer(7, at: "count", multipleOf: 5) } == [
            ValidationIssue(path: ["count"], code: "not_multiple_of", params: ["divisor": "5", "origin": "number"]),
        ])
        #expect(issues { $0.integer(10, minimum: 1, maximum: 10, exclusiveMinimum: 0, multipleOf: 5) }.isEmpty)
    }

    // MARK: Arrays

    @Test func arrayCountsAndUniqueness() {
        #expect(issues { $0.array([1], at: "ids", minItems: 2) } == [
            ValidationIssue(path: ["ids"], code: "too_small", params: ["origin": "array", "minimum": "2", "inclusive": "true"]),
        ])
        #expect(issues { $0.array([1, 2, 3], at: "ids", maxItems: 2) } == [
            ValidationIssue(path: ["ids"], code: "too_big", params: ["origin": "array", "maximum": "2", "inclusive": "true"]),
        ])
        #expect(issues { $0.array([1, 2, 1], at: "ids", uniqueItems: true) } == [
            ValidationIssue(path: ["ids", "2"], code: "custom", params: ["origin": "array", "check": "unique_items"]),
        ])
        #expect(issues { $0.array([1, 2, 1], uniqueItems: false) }.isEmpty)
    }

    // MARK: Optional and nested values

    @Test func nilSkipsEveryRule() {
        let found = issues { context in
            context.string(nil, at: "a", minLength: 1)
            context.number(Double?.none, at: "b", minimum: 1)
            context.integer(Int?.none, at: "c", minimum: 1)
            context.array([Int]?.none, at: "d", minItems: 1)
            context.nested(Owner?.none, at: "e")
            context.string(Field<String>.absent.value, at: "f", minLength: 1)
        }
        #expect(found.isEmpty)
    }

    @Test func nestedValuesBuildThePath() {
        let cat = Cat(
            name: "",
            nickname: .value("x"),
            age: 31,
            owner: Owner(email: "nope"),
            friends: [Owner(email: "a@b.co"), Owner(email: "bad")],
            tags: ["ok", "x", "ok", "four"],
            status: .unknown("lost")
        )
        let issues = Validation.issues(of: cat)
        #expect(issues.map(\.dottedPath) == ["name", "nickname", "age", "owner.email", "friends.1.email", "tags", "tags.2", "tags.1", "status"])
        #expect(issues.map(\.code) == ["too_small", "too_small", "too_big", "invalid_format", "invalid_format", "too_big", "custom", "too_small", "invalid_value"])
        #expect(issues.last?.params == ["values": "available|pending|sold"])
        #expect(issues[4].path == ["friends", "1", "email"])
    }

    @Test func mapsValidateInKeyOrder() {
        let owners = ["zed": Owner(email: "z"), "amy": Owner(email: "a")]
        #expect(issues { $0.nested(owners, at: "owners") }.map(\.dottedPath) == ["owners.amy.email", "owners.zed.email"])
    }

    @Test func customAndUnrecognizedKeys() {
        let found = issues { context in
            context.scope("profile") { context in
                context.custom(at: "phone", params: ["code": "phone_invalid"])
                context.unrecognizedKeys(["extra", "other"])
                context.unrecognizedKeys([])
            }
        }
        #expect(found == [
            ValidationIssue(path: ["profile", "phone"], code: "custom", params: ["code": "phone_invalid"]),
            ValidationIssue(path: ["profile"], code: "unrecognized_keys", params: ["keys": "extra|other"]),
        ])
    }

    // MARK: Results

    @Test func safeParseAndParse() throws {
        let valid = Cat(name: "Mia")
        #expect(Validation.safeParse(valid).isSuccess)
        #expect(Validation.safeParse(valid).value?.name == "Mia")
        #expect(try Validation.parse(valid).name == "Mia")

        let invalid = Cat(name: "")
        let result = Validation.safeParse(invalid)
        #expect(!result.isSuccess)
        #expect(result.issues == [ValidationIssue(path: ["name"], code: "too_small", params: ["origin": "string", "minimum": "1", "inclusive": "true"])])
        #expect(throws: ValidationError(issues: result.issues)) {
            try Validation.parse(invalid)
        }
    }

    @Test func issueCodesAreZods() {
        #expect([
            ValidationIssue.Code.tooSmall, ValidationIssue.Code.tooBig, ValidationIssue.Code.invalidFormat,
            ValidationIssue.Code.invalidValue, ValidationIssue.Code.invalidType, ValidationIssue.Code.notMultipleOf,
            ValidationIssue.Code.unrecognizedKeys, ValidationIssue.Code.custom,
        ] == ["too_small", "too_big", "invalid_format", "invalid_value", "invalid_type", "not_multiple_of", "unrecognized_keys", "custom"])
    }

    @Test func numbersAreWrittenAsJavaScriptWould() {
        #expect(ValidationContext.text(of: 3) == "3")
        #expect(ValidationContext.text(of: -2.5) == "-2.5")
        #expect(ValidationContext.text(of: 0.1) == "0.1")
    }

    @Test func descriptionIsReadable() {
        let issue = ValidationIssue(path: ["a", "0"], code: "too_small", params: ["minimum": "1", "origin": "array"])
        #expect(issue.description == "a.0: too_small (minimum=1, origin=array)")
        #expect(ValidationIssue(path: [], code: "custom").description == "(root): custom")
    }
}
