import Foundation

/// An enum that never fails on a value it does not know: every enum Molda generates is open, so a
/// server that adds a status does not break an app already in the store.
///
/// The generated code is the cases, one `unknown` case holding the raw value, the list of known
/// cases and the raw value of each; decoding, encoding, `init(rawValue:)`, `isKnown` and
/// `resolved(fallback:)` come from here:
///
///     public enum PetStatus: OpenEnum {
///         case available, pending, sold
///         case unknown(String)
///
///         public static let knownCases: [PetStatus] = [.available, .pending, .sold]
///
///         public var rawValue: String {
///             switch self {
///             case .available: "available"
///             case .pending: "pending"
///             case .sold: "sold"
///             case .unknown(let rawValue): rawValue
///             }
///         }
///
///         public var labelKey: String {
///             switch self {
///             case .available: "pet.enums.PetStatus.available"
///             case .pending: "pet.enums.PetStatus.pending"
///             case .sold: "pet.enums.PetStatus.sold"
///             case .unknown: OpenEnumLabel.unknownKey
///             }
///         }
///     }
///
/// An integer enum is the same with `case unknown(Int)` and `rawValue: Int`. Build values with
/// `init(rawValue:)`, not `.unknown(_:)`: given a known raw value it answers the known case, so
/// `.unknown("sold")` never appears and equality stays by case.
public protocol OpenEnum: RawRepresentable, Codable, Hashable, Sendable
where RawValue: OpenEnumRawValue {
    /// Every case the document declares, in its order; never `unknown`.
    static var knownCases: [Self] { get }

    /// The case that keeps a value the document does not declare. A generated
    /// `case unknown(String)` (or `Int`) satisfies it.
    static func unknown(_ rawValue: RawValue) -> Self

    /// The known case with this raw value, else `unknown(rawValue)`. Never fails.
    init(rawValue: RawValue)

    /// The i18n key of the value's label, `<namespace>.enums.<Type>.<case>`
    /// (`pet.enums.PetStatus.sold`); `OpenEnumLabel.unknownKey` for an unknown value.
    var labelKey: String { get }
}

/// The raw values an open enum can carry: the wire's strings and integers.
public protocol OpenEnumRawValue: Codable, Hashable, Sendable {
    /// The value as an option's `id`: a string as it is, an integer in its digits.
    var optionId: String { get }

    /// The value an option's `id` stands for; `nil` when the text is not one (`"one"` for an integer).
    init?(optionId: String)
}

extension String: OpenEnumRawValue {
    public var optionId: String { self }

    public init?(optionId: String) {
        self = optionId
    }
}

extension Int: OpenEnumRawValue {
    public var optionId: String { String(self) }

    public init?(optionId: String) {
        guard let value = Int(optionId) else { return nil }
        self = value
    }
}

extension OpenEnum {
    public init(rawValue: RawValue) {
        self = Self.knownCases.first { $0.rawValue == rawValue } ?? Self.unknown(rawValue)
    }

    /// Whether the value is one the document declares.
    public var isKnown: Bool {
        Self.knownCases.contains(self)
    }

    /// The value itself when known, else `fallback`: what a screen shows for a status it cannot
    /// name. `x-fallback` in the document becomes the generated `fallback` this is usually given.
    public func resolved(fallback: Self) -> Self {
        isKnown ? self : fallback
    }

    /// The raw values of every known case: the `values` of an `invalid_value` issue.
    public static var knownRawValues: [RawValue] {
        knownCases.map(\.rawValue)
    }
}

// The stdlib gives `RawRepresentable` a Codable that fails on an unknown raw value; these are more
// specific (they need `OpenEnum`), so they win and never fail.
extension OpenEnum where RawValue == String {
    public init(from decoder: any Decoder) throws {
        self.init(rawValue: try decoder.singleValueContainer().decode(String.self))
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

extension OpenEnum where RawValue == Int {
    public init(from decoder: any Decoder) throws {
        self.init(rawValue: try decoder.singleValueContainer().decode(Int.self))
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}
