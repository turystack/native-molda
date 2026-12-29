import Foundation
import Testing
@testable import MoldaRuntime

extension PetStatus: EnumOptions {
    static let options: [EnumOption<PetStatus>] = [
        EnumOption(id: "available", labelKey: "pet.enums.PetStatus.available", value: .available),
        EnumOption(id: "pending", labelKey: "pet.enums.PetStatus.pending", value: .pending),
        EnumOption(id: "sold", labelKey: "pet.enums.PetStatus.sold", value: .sold),
    ]
}

private let words: [String: String] = [
    "pet.enums.PetStatus.available": "Disponível",
    "pet.enums.PetStatus.sold": "Vendido",
    OpenEnumLabel.unknownKey: "Outro",
]

@Suite("Enum labels")
struct EnumLabelTests {
    @Test func aKnownValueReadsItsOwnWords() {
        #expect(PetStatus.available.label { words[$0] } == "Disponível")
    }

    @Test func aKnownValueWithoutWordsReadsItsRawValue() {
        #expect(PetStatus.pending.label { words[$0] } == "pending")
        #expect(Priority.high.label { _ in nil } == "2")
    }

    @Test func anUnknownValueReadsTheNeutralWords() {
        #expect(PetStatus(rawValue: "adopted").labelKey == "molda.enums.unknown")
        #expect(PetStatus(rawValue: "adopted").label { words[$0] } == "Outro")
        #expect(PetStatus(rawValue: "adopted").label { _ in nil } == "adopted")
    }

    @Test func anOptionIsTheRawValueAsTextAndTheKey() {
        #expect(PetStatus.sold.option == EnumOption(id: "sold", labelKey: "pet.enums.PetStatus.sold", value: .sold))
        #expect(Priority.low.option.id == "1")
        #expect(PetStatus.options.map { $0.label { words[$0] } } == ["Disponível", "pending", "Vendido"])
    }

    @Test func anOptionIdReadsBackAsTheValue() {
        #expect(PetStatus(optionId: "sold") == .sold)
        #expect(PetStatus(optionId: "adopted") == .unknown("adopted"))
        #expect(Priority(optionId: "2") == .high)
        #expect(Priority(optionId: "9") == .unknown(9))
        #expect(Priority(optionId: "two") == nil)
    }

    @Test func anUnknownSelectionJoinsTheOptionsWithTheNeutralLabel() {
        let unknown = PetStatus(rawValue: "adopted")
        let options = PetStatus.options(including: unknown)
        #expect(options.map(\.id) == ["available", "pending", "sold", "adopted"])
        #expect(options.last?.labelKey == OpenEnumLabel.unknownKey)
        #expect(PetStatus.options(including: .sold) == PetStatus.options)
        #expect(PetStatus.options(including: nil) == PetStatus.options)
    }
}

struct Signup: Validatable {
    var name: String
    var email: String
    var nickname: String

    func validate(into context: inout ValidationContext) {
        context.string(name, at: "name", minLength: 2)
        context.string(email, at: "email", format: .email)
        context.string(nickname, at: "nickname", minLength: 3)
    }
}

@Suite("Validation by field")
struct ValidationByFieldTests {
    let signup = Signup(name: "A", email: "nope", nickname: "ab")

    @Test func onlyJudgesTheFieldsOfTheStep() {
        let step = Validation.safeParse(signup, only: ["name", "email"])
        #expect(step.issues.map(\.dottedPath) == ["name", "email"])
        #expect(Validation.safeParse(Signup(name: "Ana", email: "ana@example.com", nickname: "a"), only: ["name", "email"]).isSuccess)
        #expect(throws: ValidationError.self) { try Validation.parse(signup, only: ["nickname"]) }
    }

    @Test func issuesForAFieldAreWhatTheFormShowsUnderIt() {
        let result = Validation.safeParse(signup)
        #expect(result.issues(for: "email").map(\.messageKey) == ["invalid_email"])
        #expect(result.issues(for: "name").map(\.messageKey) == ["too_small"])
        #expect(result.issues(for: "missing").isEmpty)
        #expect(result.issues.byField.keys.sorted() == ["email", "name", "nickname"])
    }
}
