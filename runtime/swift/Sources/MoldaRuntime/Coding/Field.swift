import Foundation

/// A member of a PATCH body, where "not sent" and "sent as null" mean different things: absent
/// leaves the stored value alone, `null` clears it, a value replaces it.
///
/// Inside a keyed container, `encode(_:forKey:)` leaves an absent field out and writes `null` for
/// a null one; `decodeField(_:forKey:)` reads a missing key as absent and `null` as null:
///
///     try container.encode(nickname, forKey: .nickname)
///     nickname = try container.decodeField(String.self, forKey: .nickname)
///
/// On its own (an array element, a single value) there is no key to leave out, so absent and null
/// both encode as `null` and decode as `null`.
public enum Field<Value> {
    case absent
    case null
    case value(Value)

    /// A field from an optional: `nil` is `null`, anything else is the value.
    public init(_ optional: Value?) {
        self = optional.map(Field.value) ?? .null
    }

    /// The value, when there is one.
    public var value: Value? {
        if case .value(let value) = self { return value }
        return nil
    }

    /// Whether the field is left out of the body.
    public var isAbsent: Bool {
        if case .absent = self { return true }
        return false
    }

    /// Whether the field is sent as `null`.
    public var isNull: Bool {
        if case .null = self { return true }
        return false
    }

    /// The same field with its value transformed; absent and null stay as they are.
    public func map<Other>(_ transform: (Value) throws -> Other) rethrows -> Field<Other> {
        switch self {
        case .absent: return .absent
        case .null: return .null
        case .value(let value): return .value(try transform(value))
        }
    }
}

extension Field: Sendable where Value: Sendable {}
extension Field: Equatable where Value: Equatable {}
extension Field: Hashable where Value: Hashable {}

extension Field: Encodable where Value: Encodable {
    public func encode(to encoder: any Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .absent, .null: try container.encodeNil()
        case .value(let value): try container.encode(value)
        }
    }
}

extension Field: Decodable where Value: Decodable {
    public init(from decoder: any Decoder) throws {
        let container = try decoder.singleValueContainer()
        self = container.decodeNil() ? .null : .value(try container.decode(Value.self))
    }
}

extension KeyedEncodingContainer {
    /// Leaves `.absent` out, writes `null` for `.null` and the value for `.value`.
    public mutating func encode<Value: Encodable>(_ field: Field<Value>, forKey key: Key) throws {
        switch field {
        case .absent: return
        case .null: try encodeNil(forKey: key)
        case .value(let value): try encode(value, forKey: key)
        }
    }

    /// The same, for a value with its own wire format (a date-time, a decimal).
    public mutating func encode<Format: WireFormat>(
        _ field: Field<Format.Value>, format: Format.Type, forKey key: Key
    ) throws {
        switch field {
        case .absent: return
        case .null: try encodeNil(forKey: key)
        case .value(let value): try encode(WireFormatted<Format>(value), forKey: key)
        }
    }
}

extension KeyedDecodingContainer {
    /// A missing key is `.absent`, `null` is `.null`, anything else is decoded as `Value`.
    public func decodeField<Value: Decodable>(_ type: Value.Type, forKey key: Key) throws -> Field<Value> {
        guard contains(key) else { return .absent }
        if try decodeNil(forKey: key) { return .null }
        return .value(try decode(Value.self, forKey: key))
    }

    /// The same, for a value with its own wire format (a date-time, a decimal).
    public func decodeField<Format: WireFormat>(_ format: Format.Type, forKey key: Key) throws -> Field<Format.Value> {
        guard contains(key) else { return .absent }
        if try decodeNil(forKey: key) { return .null }
        return .value(try decode(WireFormatted<Format>.self, forKey: key).value)
    }

    /// Lets a synthesized `Decodable` read a `Field` property with the same rules as
    /// `decodeField(_:forKey:)` (the default would fail on a missing key).
    public func decode<Value: Decodable>(_ type: Field<Value>.Type, forKey key: Key) throws -> Field<Value> {
        try decodeField(Value.self, forKey: key)
    }
}
