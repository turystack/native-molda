import Foundation

/// One rule a value broke, in Zod 4's terms so the app, the web and the API speak of it the same
/// way: where (`path`), which rule (`code`) and the rule's numbers (`params`).
///
///     ValidationIssue(path: ["owner", "email"], code: "invalid_format", params: ["format": "email"])
///     ValidationIssue(path: ["name"], code: "too_small", params: ["origin": "string", "minimum": "1", "inclusive": "true"])
///
/// Params are text on both platforms: numbers are written as JavaScript would (`3`, `2.5`),
/// booleans as `true`/`false`.
public struct ValidationIssue: Hashable, Sendable, CustomStringConvertible {
    /// The members from the root to the value, array indices as text: `["pets", "0", "name"]`.
    public var path: [String]
    /// Zod's code: one of `ValidationIssue.Code`.
    public var code: String
    /// The rule's details: `minimum`, `maximum`, `inclusive`, `origin`, `format`, `pattern`,
    /// `divisor`, `expected`, `values`, `keys`.
    public var params: [String: String]

    public init(path: [String], code: String, params: [String: String] = [:]) {
        self.path = path
        self.code = code
        self.params = params
    }

    /// The path joined by dots, as the Turystack error body writes it: `pets.0.name`.
    public var dottedPath: String {
        path.joined(separator: ".")
    }

    /// The key of the issue's words, the one react-i18n's `transfer.rowError(code)` reads, so the
    /// web's words serve the app too: the code itself (`too_small`, `too_big`, `invalid_type`,
    /// `invalid_value`, `not_multiple_of`); for `invalid_format`, its format's own key
    /// (`invalid_email`, `invalid_url`, `invalid_uuid`, `invalid_date`, `invalid_datetime`),
    /// else `invalid_format` (a `regex`); `invalid` for any other code (`custom`,
    /// `unrecognized_keys`). react-i18n's words take no params; `params` stays on the issue for
    /// words of the app's own that do (`{minimum}`).
    public var messageKey: String {
        Self.messageKey(code: code, params: params)
    }

    /// `messageKey` of an issue with this `code` and `params`.
    public static func messageKey(code: String, params: [String: String]) -> String {
        switch code {
        case Code.tooSmall, Code.tooBig, Code.invalidType, Code.invalidValue, Code.notMultipleOf:
            return code
        case Code.invalidFormat:
            switch params["format"] {
            case "email": return "invalid_email"
            case "url": return "invalid_url"
            case "uuid": return "invalid_uuid"
            case "date": return "invalid_date"
            case "datetime": return "invalid_datetime"
            default: return Code.invalidFormat
            }
        default:
            return "invalid"
        }
    }

    public var description: String {
        let details = params.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value)" }.joined(separator: ", ")
        return "\(dottedPath.isEmpty ? "(root)" : dottedPath): \(code)" + (details.isEmpty ? "" : " (\(details))")
    }

    /// Zod 4's issue codes, the only values `code` takes.
    public enum Code: Sendable {
        public static let tooSmall = "too_small"
        public static let tooBig = "too_big"
        public static let invalidFormat = "invalid_format"
        public static let invalidValue = "invalid_value"
        public static let invalidType = "invalid_type"
        public static let notMultipleOf = "not_multiple_of"
        public static let unrecognizedKeys = "unrecognized_keys"
        public static let custom = "custom"
    }

    /// What the value was measured as in a `too_small` / `too_big`: Zod's `origin`.
    public enum Origin: Sendable {
        public static let string = "string"
        public static let number = "number"
        public static let array = "array"
    }
}

/// The issues of a value that did not pass, thrown by `Validation.parse`.
public struct ValidationError: Error, Hashable, Sendable, CustomStringConvertible {
    public var issues: [ValidationIssue]

    public init(issues: [ValidationIssue]) {
        self.issues = issues
    }

    public var description: String {
        "Validation failed: " + issues.map(\.description).joined(separator: "; ")
    }
}

/// A value that knows its rules. Generated types implement it from the document's constraints;
/// an app can add its own for a form model.
///
///     extension Cat: Validatable {
///         public func validate(into context: inout ValidationContext) {
///             context.string(name, at: "name", minLength: 1, maxLength: 60)
///             context.nested(owner, at: "owner")
///         }
///     }
public protocol Validatable {
    func validate(into context: inout ValidationContext)
}

/// The outcome of `Validation.safeParse`: the value, or every issue it has.
public enum ValidationResult<Value> {
    case success(Value)
    case failure([ValidationIssue])

    /// The value, when it passed.
    public var value: Value? {
        if case .success(let value) = self { return value }
        return nil
    }

    /// The issues; empty when it passed.
    public var issues: [ValidationIssue] {
        if case .failure(let issues) = self { return issues }
        return []
    }

    public var isSuccess: Bool {
        if case .success = self { return true }
        return false
    }
}

extension ValidationResult {
    /// The issues at one field, by its dotted path (`"name"`, `"total.currency"`, `"lines.0.sku"`;
    /// `""` is the value itself): what a form shows under that field.
    public func issues(for path: String) -> [ValidationIssue] {
        issues.issues(for: path)
    }
}

extension Array where Element == ValidationIssue {
    /// The issues whose dotted path is `path` exactly, in order.
    public func issues(for path: String) -> [ValidationIssue] {
        filter { $0.dottedPath == path }
    }

    /// Every issue under its dotted path, for binding a whole form at once.
    public var byField: [String: [ValidationIssue]] {
        Dictionary(grouping: self, by: \.dottedPath)
    }

    /// The issues at or under one of `paths` (dotted, as `issues(for:)` takes them): `"total"`
    /// keeps `total` and `total.currency`, never `totalCount`.
    public func only(_ paths: [String]) -> [ValidationIssue] {
        filter { issue in
            let dotted = issue.dottedPath
            return paths.contains { dotted == $0 || $0.isEmpty || dotted.hasPrefix($0 + ".") }
        }
    }
}

extension ValidationResult: Sendable where Value: Sendable {}
extension ValidationResult: Equatable where Value: Equatable {}

/// Zod's `safeParse` and `parse` for a `Validatable`: every rule runs, so a form shows all its
/// errors at once, not the first.
public enum Validation: Sendable {
    /// `.success(value)` when no rule broke, else `.failure` with every issue.
    public static func safeParse<Value: Validatable>(_ value: Value) -> ValidationResult<Value> {
        let issues = issues(of: value)
        return issues.isEmpty ? .success(value) : .failure(issues)
    }

    /// The value when no rule broke; throws `ValidationError` with every issue otherwise.
    @discardableResult
    public static func parse<Value: Validatable>(_ value: Value) throws(ValidationError) -> Value {
        switch safeParse(value) {
        case .success(let value): return value
        case .failure(let issues): throw ValidationError(issues: issues)
        }
    }

    /// Every issue of `value`, in the order the rules ran.
    public static func issues(of value: some Validatable) -> [ValidationIssue] {
        var context = ValidationContext()
        value.validate(into: &context)
        return context.issues
    }

    /// Zod's `pick(…).safeParse` for a step of a form: only the rules at or under `only` (dotted
    /// paths: `["name", "total"]` judges `name`, `total` and `total.currency`), the rest of the
    /// value left unjudged.
    public static func safeParse<Value: Validatable>(_ value: Value, only paths: [String]) -> ValidationResult<Value> {
        let issues = issues(of: value).only(paths)
        return issues.isEmpty ? .success(value) : .failure(issues)
    }

    /// `parse` for the fields `only` names; throws `ValidationError` with their issues.
    @discardableResult
    public static func parse<Value: Validatable>(_ value: Value, only paths: [String]) throws(ValidationError) -> Value {
        switch safeParse(value, only: paths) {
        case .success(let value): return value
        case .failure(let issues): throw ValidationError(issues: issues)
        }
    }
}
