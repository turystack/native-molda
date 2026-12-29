import Foundation

/// The string formats a rule can check, the document's `format` values that have one.
///
/// The issue names them as Zod 4 does: `email`, `uuid`, `url`, `date`, `datetime`; a `pattern`
/// is `regex`.
public enum StringFormat: String, Hashable, Sendable, CaseIterable {
    case email
    case uuid
    case uri
    case date
    case dateTime

    /// The `format` param of the `invalid_format` issue: Zod 4's name for the check.
    public var issueName: String {
        switch self {
        case .email: "email"
        case .uuid: "uuid"
        case .uri: "url"
        case .date: "date"
        case .dateTime: "datetime"
        }
    }

    /// The format a document's `format` names (`email`, `uuid`, `uri`, `date`, `date-time`), or
    /// `nil` for one with no check yet (`ipv4`, `ipv6`, `duration`, `byte`, `binary`).
    public init?(openAPIName: String) {
        switch openAPIName {
        case "email": self = .email
        case "uuid": self = .uuid
        case "uri": self = .uri
        case "date": self = .date
        case "date-time": self = .dateTime
        default: return nil
        }
    }

    /// Whether `text` is written in this format.
    public func matches(_ text: String) -> Bool {
        switch self {
        case .email: RegularExpressionCache.shared.matches(text, pattern: Self.emailPattern)
        case .uuid: RegularExpressionCache.shared.matches(text, pattern: Self.uuidPattern)
        case .uri:
            if let components = URLComponents(string: text), let scheme = components.scheme, !scheme.isEmpty {
                true
            } else {
                false
            }
        case .date: CalendarDate(text) != nil
        case .dateTime: DateTimeFormat.parse(text) != nil
        }
    }

    /// Zod 4's `z.email()` default.
    static let emailPattern = #"^(?!\.)(?!.*\.\.)([A-Za-z0-9_'+\-\.]*)[A-Za-z0-9_+-]@([A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$"#

    /// Zod 4's `z.uuid()`: RFC 9562 versions 1–8, plus the nil and max UUIDs.
    static let uuidPattern = #"^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$"#
}

/// Where a `Validatable` writes what it broke: the path being validated and the issues so far.
///
/// Each rule helper takes the value and the member it sits at; `nil` (or a `Field` that is not a
/// value, through `.value`) skips the rule, since an optional member that is not there has nothing
/// to break. `nested` walks into another `Validatable`, so a path reads `["pets", "0", "name"]`.
///
///     context.string(email, at: "email", format: .email)
///     context.integer(age, at: "age", minimum: 0, maximum: 150)
///     context.array(tags, at: "tags", maxItems: 10, uniqueItems: true)
///     context.each(tags, at: "tags") { context, tag in context.string(tag, minLength: 1) }
///     context.nested(owner, at: "owner")
public struct ValidationContext: Sendable {
    /// The members from the root to the value being validated now.
    public private(set) var path: [String]
    /// Every issue reported so far.
    public private(set) var issues: [ValidationIssue]

    public init(path: [String] = []) {
        self.path = path
        self.issues = []
    }

    /// Whether nothing has broken so far.
    public var isValid: Bool { issues.isEmpty }

    // MARK: Path

    /// Runs `body` one member deeper; `nil` stays at the current path.
    public mutating func scope(_ key: String?, _ body: (inout ValidationContext) -> Void) {
        guard let key else { return body(&self) }
        path.append(key)
        body(&self)
        path.removeLast()
    }

    /// Records an issue at the current path, or one member deeper.
    public mutating func report(_ code: String, params: [String: String] = [:], at key: String? = nil) {
        issues.append(ValidationIssue(path: key.map { path + [$0] } ?? path, code: code, params: params))
    }

    /// A rule of the app's own: Zod's `custom`, with whatever params it needs.
    public mutating func custom(at key: String? = nil, params: [String: String] = [:]) {
        report(ValidationIssue.Code.custom, params: params, at: key)
    }

    // MARK: Strings

    /// Length (in UTF-16 units, as JavaScript and Kotlin count), `pattern` (found anywhere, as
    /// JSON Schema reads it) and `format`.
    public mutating func string(
        _ value: String?,
        at key: String? = nil,
        minLength: Int? = nil,
        maxLength: Int? = nil,
        pattern: String? = nil,
        format: StringFormat? = nil
    ) {
        guard let value else { return }
        let length = value.utf16.count
        if let minLength, length < minLength {
            report(ValidationIssue.Code.tooSmall, params: Self.bound("minimum", minLength, origin: ValidationIssue.Origin.string, inclusive: true), at: key)
        }
        if let maxLength, length > maxLength {
            report(ValidationIssue.Code.tooBig, params: Self.bound("maximum", maxLength, origin: ValidationIssue.Origin.string, inclusive: true), at: key)
        }
        if let pattern, !RegularExpressionCache.shared.matches(value, pattern: pattern) {
            report(ValidationIssue.Code.invalidFormat, params: ["format": "regex", "origin": ValidationIssue.Origin.string, "pattern": pattern], at: key)
        }
        if let format, !format.matches(value) {
            report(ValidationIssue.Code.invalidFormat, params: ["format": format.issueName, "origin": ValidationIssue.Origin.string], at: key)
        }
    }

    // MARK: Numbers

    /// Bounds and `multipleOf` for a floating-point number; NaN and infinity are `invalid_type`.
    public mutating func number<Number: BinaryFloatingPoint>(
        _ value: Number?,
        at key: String? = nil,
        minimum: Double? = nil,
        maximum: Double? = nil,
        exclusiveMinimum: Double? = nil,
        exclusiveMaximum: Double? = nil,
        multipleOf: Double? = nil
    ) {
        guard let value else { return }
        let number = Double(value)
        guard number.isFinite else {
            return report(ValidationIssue.Code.invalidType, params: ["expected": "number"], at: key)
        }
        checkBounds(
            number, at: key, minimum: minimum, maximum: maximum,
            exclusiveMinimum: exclusiveMinimum, exclusiveMaximum: exclusiveMaximum, text: Self.text(of:)
        )
        if let multipleOf, multipleOf != 0,
           let dividend = DecimalParsing.decimal(from: "\(number)"),
           let divisor = DecimalParsing.decimal(from: "\(multipleOf)"),
           !Self.divides(divisor, dividend)
        {
            report(ValidationIssue.Code.notMultipleOf, params: ["divisor": Self.text(of: multipleOf), "origin": ValidationIssue.Origin.number], at: key)
        }
    }

    /// Bounds and `multipleOf` for a `Decimal`, compared exactly.
    public mutating func number(
        _ value: Decimal?,
        at key: String? = nil,
        minimum: Decimal? = nil,
        maximum: Decimal? = nil,
        exclusiveMinimum: Decimal? = nil,
        exclusiveMaximum: Decimal? = nil,
        multipleOf: Decimal? = nil
    ) {
        guard let value else { return }
        guard !value.isNaN else {
            return report(ValidationIssue.Code.invalidType, params: ["expected": "number"], at: key)
        }
        checkBounds(
            value, at: key, minimum: minimum, maximum: maximum,
            exclusiveMinimum: exclusiveMinimum, exclusiveMaximum: exclusiveMaximum, text: DecimalParsing.string(from:)
        )
        if let multipleOf, multipleOf != 0, !Self.divides(multipleOf, value) {
            report(ValidationIssue.Code.notMultipleOf, params: ["divisor": DecimalParsing.string(from: multipleOf), "origin": ValidationIssue.Origin.number], at: key)
        }
    }

    /// Bounds and `multipleOf` for an integer of any width.
    public mutating func integer<Integer: BinaryInteger>(
        _ value: Integer?,
        at key: String? = nil,
        minimum: Int64? = nil,
        maximum: Int64? = nil,
        exclusiveMinimum: Int64? = nil,
        exclusiveMaximum: Int64? = nil,
        multipleOf: Int64? = nil
    ) {
        guard let value else { return }
        let integer = Int64(clamping: value)
        checkBounds(
            integer, at: key, minimum: minimum, maximum: maximum,
            exclusiveMinimum: exclusiveMinimum, exclusiveMaximum: exclusiveMaximum, text: { String($0) }
        )
        if let multipleOf, multipleOf != 0, integer % multipleOf != 0 {
            report(ValidationIssue.Code.notMultipleOf, params: ["divisor": String(multipleOf), "origin": ValidationIssue.Origin.number], at: key)
        }
    }

    // MARK: Arrays

    /// Item count bounds.
    public mutating func array<Element>(
        _ value: [Element]?,
        at key: String? = nil,
        minItems: Int? = nil,
        maxItems: Int? = nil
    ) {
        guard let value else { return }
        if let minItems, value.count < minItems {
            report(ValidationIssue.Code.tooSmall, params: Self.bound("minimum", minItems, origin: ValidationIssue.Origin.array, inclusive: true), at: key)
        }
        if let maxItems, value.count > maxItems {
            report(ValidationIssue.Code.tooBig, params: Self.bound("maximum", maxItems, origin: ValidationIssue.Origin.array, inclusive: true), at: key)
        }
    }

    /// Item count bounds and, when `uniqueItems`, no element twice. Zod has no unique-items
    /// check, so every repeat is `custom` with `origin: array` and `check: unique_items`, at the
    /// repeated element's index: `["a", "b", "a"]` reports `tags.2`.
    public mutating func array<Element: Hashable>(
        _ value: [Element]?,
        at key: String? = nil,
        minItems: Int? = nil,
        maxItems: Int? = nil,
        uniqueItems: Bool
    ) {
        guard let value else { return }
        array(value, at: key, minItems: minItems, maxItems: maxItems)
        guard uniqueItems else { return }
        var seen = Set<Element>()
        scope(key) { context in
            for (index, element) in value.enumerated() where !seen.insert(element).inserted {
                context.report(
                    ValidationIssue.Code.custom,
                    params: ["origin": ValidationIssue.Origin.array, "check": "unique_items"],
                    at: String(index)
                )
            }
        }
    }

    /// Runs `body` for every element, one member deeper and then at the element's index.
    public mutating func each<Element>(
        _ values: [Element]?,
        at key: String? = nil,
        _ body: (inout ValidationContext, Element) -> Void
    ) {
        guard let values else { return }
        scope(key) { context in
            for (index, element) in values.enumerated() {
                context.scope(String(index)) { body(&$0, element) }
            }
        }
    }

    /// Runs `body` for every entry of a map, at its key, in key order so the issues come out the
    /// same every time.
    public mutating func each<Element>(
        _ values: [String: Element]?,
        at key: String? = nil,
        _ body: (inout ValidationContext, Element) -> Void
    ) {
        guard let values else { return }
        scope(key) { context in
            for entryKey in values.keys.sorted() {
                context.scope(entryKey) { body(&$0, values[entryKey]!) }
            }
        }
    }

    // MARK: Nested values

    /// The rules of another `Validatable`, one member deeper.
    public mutating func nested<Value: Validatable>(_ value: Value?, at key: String? = nil) {
        guard let value else { return }
        scope(key) { value.validate(into: &$0) }
    }

    /// The rules of every element, at its index.
    public mutating func nested<Value: Validatable>(_ values: [Value]?, at key: String? = nil) {
        each(values, at: key) { context, element in element.validate(into: &context) }
    }

    /// The rules of every map value, at its key.
    public mutating func nested<Value: Validatable>(_ values: [String: Value]?, at key: String? = nil) {
        each(values, at: key) { context, element in element.validate(into: &context) }
    }

    // MARK: Enums and keys

    /// An open enum that must be a known case, as a request should be: `invalid_value` with the
    /// known raw values in `values`, joined by `|`.
    public mutating func known<Value: OpenEnum>(_ value: Value?, at key: String? = nil) {
        guard let value, !value.isKnown else { return }
        let values = Value.knownRawValues.map { "\($0)" }.joined(separator: "|")
        report(ValidationIssue.Code.invalidValue, params: ["values": values], at: key)
    }

    /// Members the schema does not declare: `unrecognized_keys` with them in `keys`, joined by `|`.
    public mutating func unrecognizedKeys(_ keys: [String], at key: String? = nil) {
        guard !keys.isEmpty else { return }
        report(ValidationIssue.Code.unrecognizedKeys, params: ["keys": keys.joined(separator: "|")], at: key)
    }

    // MARK: Helpers

    private mutating func checkBounds<Number: Comparable>(
        _ value: Number,
        at key: String?,
        minimum: Number?,
        maximum: Number?,
        exclusiveMinimum: Number?,
        exclusiveMaximum: Number?,
        text: (Number) -> String
    ) {
        let origin = ValidationIssue.Origin.number
        if let minimum, value < minimum {
            report(ValidationIssue.Code.tooSmall, params: ["origin": origin, "minimum": text(minimum), "inclusive": "true"], at: key)
        }
        if let exclusiveMinimum, value <= exclusiveMinimum {
            report(ValidationIssue.Code.tooSmall, params: ["origin": origin, "minimum": text(exclusiveMinimum), "inclusive": "false"], at: key)
        }
        if let maximum, value > maximum {
            report(ValidationIssue.Code.tooBig, params: ["origin": origin, "maximum": text(maximum), "inclusive": "true"], at: key)
        }
        if let exclusiveMaximum, value >= exclusiveMaximum {
            report(ValidationIssue.Code.tooBig, params: ["origin": origin, "maximum": text(exclusiveMaximum), "inclusive": "false"], at: key)
        }
    }

    private static func bound(_ name: String, _ value: Int, origin: String, inclusive: Bool) -> [String: String] {
        ["origin": origin, name: String(value), "inclusive": inclusive ? "true" : "false"]
    }

    /// Whether `dividend` is a whole number of `divisor`s, exactly: `0.3` is a multiple of `0.1`.
    private static func divides(_ divisor: Decimal, _ dividend: Decimal) -> Bool {
        var quotient = dividend / divisor
        var rounded = Decimal()
        NSDecimalRound(&rounded, &quotient, 0, .plain)
        return rounded == quotient
    }

    /// A number as JavaScript writes it, in plain digits: `3`, not `3.0`; `2.5`; `0.0000001`, not
    /// `1e-07`.
    static func text(of number: Double) -> String {
        DecimalParsing.string(from: number)
    }
}

/// Compiled patterns, shared across validations: a document's `pattern` compiles once per run.
final class RegularExpressionCache: @unchecked Sendable {
    static let shared = RegularExpressionCache()

    private let lock = NSLock()
    private var expressions: [String: NSRegularExpression] = [:]

    /// Whether `pattern` is found in `text`. A pattern that does not compile matches nothing.
    func matches(_ text: String, pattern: String) -> Bool {
        guard let expression = expression(for: pattern) else { return false }
        let range = NSRange(text.startIndex..<text.endIndex, in: text)
        return expression.firstMatch(in: text, range: range) != nil
    }

    private func expression(for pattern: String) -> NSRegularExpression? {
        lock.lock()
        defer { lock.unlock() }
        if let expression = expressions[pattern] { return expression }
        guard let expression = try? NSRegularExpression(pattern: pattern) else { return nil }
        expressions[pattern] = expression
        return expression
    }
}
