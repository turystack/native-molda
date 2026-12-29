import EdgeCases
import Foundation
import MoldaRuntime
import NativeI18n
import Testing

// The README's "Words through native-i18n" snippet, word for word (src/readme.test.ts).
private func orderWords(order: Order, input: OrderInput) -> (String, [String]) {
    // README:begin
    TuryWords.register(["order.enums.OrderStatus.shipped": "Enviado"], localization: "pt-BR")   // the app's words, once
    let badge = order.status.label                                                              // "Enviado"; an unknown value: "Outro"
    let messages = Validation.safeParse(input).issues(for: "total.currency").map(\.message)    // ["Curto ou pequeno demais"]
    // README:end
    return (badge, messages)
}

// The EdgeCases module generated with `nativeI18n: true`: its `label` and `message` read native-i18n's TuryWords,
// so the app registers its own words once and passes no words map. TuryWords is global: one test at a time.
@Suite("Words through native-i18n", .serialized)
struct WordsTests {
    private let english = Locale(identifier: "en")
    private let portuguese = Locale(identifier: "pt-BR")

    init() {
        TuryWords.unregisterAll()
        // The app's words for its own enum keys; native-i18n has the neutral label and the validation words.
        TuryWords.register(["order.enums.OrderStatus.shipped": "Shipped", "order.enums.OrderStatus.draft": "Draft"], localization: "en")
        TuryWords.register(["order.enums.OrderStatus.shipped": "Enviado", "order.enums.OrderStatus.draft": "Rascunho"], localization: "pt-BR")
    }

    private func currencyIssues() -> [ValidationIssue] {
        Validation.safeParse(OrderInput(total: Money(amount: 10, currency: "R$"), lines: [])).issues(for: "total.currency")
    }

    @Test func aLabelAndAValidationMessageComeOutInTwoLocales() {
        TuryWords.locale = english
        #expect(OrderStatus.shipped.label == "Shipped")
        #expect(OrderStatus(rawValue: "returned").label == "Other")
        #expect(OrderStatus.placed.label == "placed")
        #expect(currencyIssues().map(\.message) == ["Too short or too small"])

        TuryWords.locale = portuguese
        #expect(OrderStatus.shipped.label == "Enviado")
        #expect(OrderStatus(rawValue: "returned").label == "Outro")
        #expect(currencyIssues().map(\.message) == ["Curto ou pequeno demais"])
        #expect(OrderStatus.options(including: OrderStatus(rawValue: "returned")).map(\.label) == ["Rascunho", "placed", "Enviado", "Outro"])
        // An error-code enum gets its label too; with no words for its key it reads its raw value.
        #expect(CreateOrderErrorCode.orderLimitReached.label == "order.limit_reached")
        TuryWords.unregisterAll()
    }

    @Test func theReadmeSnippetReadsTheAppsWordsAndNativeI18nsOwn() throws {
        TuryWords.unregisterAll()
        TuryWords.locale = portuguese
        let json = #"{"created_at":"2026-01-01T10:00:00.000Z","kind":"order","lines":[{"quantity":1,"sku":"A-1"}],"order_id":"0f8fad5b-d9cb-469f-a165-70867728950e","sequence":1,"status":"shipped","total":{"amount":19.9,"currency":"BRL"}}"#
        let order = try MoldaJSON.decoder().decode(Order.self, from: Data(json.utf8))
        let (badge, messages) = orderWords(order: order, input: OrderInput(total: Money(amount: 10, currency: "R$"), lines: []))
        #expect(badge == "Enviado")
        #expect(messages == ["Curto ou pequeno demais"])
        let returned = try MoldaJSON.decoder().decode(Order.self, from: Data(json.replacingOccurrences(of: "shipped", with: "returned").utf8))
        #expect(returned.status.label == "Outro")
        TuryWords.unregisterAll()
    }

    @Test func theAppsWordsWinOverNativeI18nsOwn() {
        TuryWords.register(["transfer.rowError.too_small": "Moeda curta demais", "molda.enums.unknown": "Outra coisa"], localization: "pt-BR")
        TuryWords.locale = portuguese
        #expect(currencyIssues().map(\.message) == ["Moeda curta demais"])
        #expect(OrderStatus(rawValue: "returned").label == "Outra coisa")
        TuryWords.unregisterAll()
    }

    @Test(arguments: ["en", "pt-BR", "es"])
    func everyMessageKeyHasNativeI18nsWords(localization: String) {
        TuryWords.unregisterAll()
        TuryWords.locale = Locale(identifier: localization)
        #expect(conformanceMessageKeys.count >= 12)
        for key in conformanceMessageKeys {
            let words = TuryWords.current.text("transfer.rowError.\(key)")
            #expect(words != nil, "\(key) has no words in \(localization)")
            #expect(words != key)
        }
        // A custom issue's messageKey is `invalid`: its message is native-i18n's words for it.
        let custom = ValidationIssue(path: [], code: "custom", params: [:])
        #expect(custom.messageKey == "invalid")
        #expect(custom.message == TuryWords.current.text("transfer.rowError.invalid"))
        TuryWords.unregisterAll()
    }
}
