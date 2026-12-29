import Foundation
import MoldaRuntime

/// The app's own words, by key: `words/en.json`, the one catalogue the iOS and the Android app both read.
///
/// It holds the enum labels Molda names (`session.enums.SessionMethod.code`, `molda.enums.unknown`), the
/// catalogue codes of the errors (`<Operation>ErrorCode` labels) and react-i18n's words for the validation
/// message keys (`too_small`, `invalid_format`, …), which native-i18n does not carry yet.
enum Words {
    static let catalogue: [String: String] = {
        guard
            let url = Bundle.main.url(forResource: "en", withExtension: "json"),
            let data = try? Data(contentsOf: url),
            let words = try? JSONDecoder().decode([String: String].self, from: data)
        else { return [:] }
        return words
    }()

    /// The lookup Molda's `label(_:)` takes: the words, or `nil` for a key the catalogue lacks.
    static let lookup: @Sendable (String) -> String? = { catalogue[$0] }

    /// An app string; the key itself when it is missing, so a gap shows on screen.
    static func text(_ key: String) -> String {
        catalogue[key] ?? key
    }

    /// What a field shows under itself: its client-side issues in the catalogue's words, then what the API
    /// refused at the same path (its code's words, else its message). `nil` when the field is fine.
    static func fieldMessage(_ field: String, issues: [ValidationIssue], serverErrors: [FieldError]) -> String? {
        let client = issues.issues(for: field).map { catalogue[$0.messageKey] ?? $0.code }
        let server = serverErrors.filter { $0.path == field }.map { catalogue[$0.code] ?? $0.message }
        let messages = client + server
        return messages.isEmpty ? nil : messages.joined(separator: "\n")
    }

    /// The words for an error the screen did not branch on: the API's message for a 4xx, a generic line
    /// for anything unexpected.
    static func message(for error: MoldaError) -> String {
        if !error.isUnexpected, let apiError = error.apiError { return apiError.message }
        return text("app.error.unexpected")
    }
}
