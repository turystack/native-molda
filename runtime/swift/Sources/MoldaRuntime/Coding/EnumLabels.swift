import Foundation

/// The label keys every open enum shares (ARCHITECTURE.md, "Enum labels").
public enum OpenEnumLabel: Sendable {
    /// The one key of a value the build does not know, whatever its enum: the app's neutral word
    /// for it ("Other", "Outro").
    public static let unknownKey = "molda.enums.unknown"
}

extension OpenEnum {
    /// The words for the value, read from the app's own lookup (`String(localized:)`, a
    /// dictionary, a remote catalogue): `words(labelKey)`, else the raw value as text. An unknown
    /// value reads `words(OpenEnumLabel.unknownKey)` instead, the neutral label, then its raw value.
    ///
    ///     Text(order.status.label { String(localized: String.LocalizationValue($0)) })
    public func label(_ words: (String) -> String?) -> String {
        words(labelKey) ?? rawValue.optionId
    }

    /// The value as one option of a picker: its `id` (the raw value as text), its `labelKey` and
    /// itself. An unknown value's option has the neutral key, so it still renders.
    public var option: EnumOption<Self> {
        EnumOption(id: rawValue.optionId, labelKey: labelKey, value: self)
    }

    /// The value an option's `id` stands for: a known case, else `unknown`; `nil` only when the
    /// text is not a raw value at all (`"one"` for an integer enum).
    public init?(optionId: String) {
        guard let raw = RawValue(optionId: optionId) else { return nil }
        self.init(rawValue: raw)
    }
}

/// One value of an open enum as a picker option: what a native-ui `TurySelectOption`,
/// `TurySegmentOption` or `TuryChipGroupOption` is made from (`id` and `label`, both strings), and
/// the typed value behind it.
///
///     TurySelect(
///         label: words("order.fields.status"),
///         value: $statusId,
///         options: OrderStatus.options.map { TurySelectOption(id: $0.id, label: $0.label(words)) }
///     )
public struct EnumOption<Value: OpenEnum>: Hashable, Sendable, Identifiable {
    /// The raw value as text: what native-ui binds the selection to.
    public let id: String
    /// The i18n key of the option's words.
    public let labelKey: String
    public let value: Value

    public init(id: String, labelKey: String, value: Value) {
        self.id = id
        self.labelKey = labelKey
        self.value = value
    }

    /// The option's words from the app's lookup, as `OpenEnum.label(_:)` reads them.
    public func label(_ words: (String) -> String?) -> String {
        value.label(words)
    }
}

/// An open enum whose known values are options (`pluginSwiftNativeUI` writes the conformance).
public protocol EnumOptions: OpenEnum {
    /// The known values, in the document's order.
    static var options: [EnumOption<Self>] { get }
}

extension EnumOptions {
    /// The known options, plus `value`'s own when it is one this build does not know, last and
    /// with the neutral label: a picker showing a value from a newer server still draws it.
    public static func options(including value: Self?) -> [EnumOption<Self>] {
        guard let value, !value.isKnown else { return options }
        return options + [value.option]
    }
}
