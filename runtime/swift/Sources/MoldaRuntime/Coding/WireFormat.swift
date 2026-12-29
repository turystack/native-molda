import Foundation

/// How a value with its own wire form crosses JSON: a date-time is a string, a decimal is a number
/// or a string. Generated code names the format at each member instead of setting a strategy on
/// the decoder, so one model decodes the same through any `JSONDecoder`:
///
///     createdAt = try container.decode(DateTimeFormat.self, forKey: .createdAt)
///     try container.encodeIfPresent(paidAt, format: DateTimeFormat.self, forKey: .paidAt)
///     amount = try container.decodeField(DecimalFormat.self, forKey: .amount)
///
/// An array of them goes through `WireFormatted`: `[WireFormatted<DateTimeFormat>]`.
public protocol WireFormat: Sendable {
    associatedtype Value: Sendable

    static func decode(from container: any SingleValueDecodingContainer) throws -> Value
    static func encode(_ value: Value, to container: inout any SingleValueEncodingContainer) throws
}

/// One value in a wire format, as a `Codable` of its own: for arrays and maps of date-times or
/// decimals, where there is no member key to call the container helpers with.
public struct WireFormatted<Format: WireFormat>: Codable, Sendable {
    public var value: Format.Value

    public init(_ value: Format.Value) {
        self.value = value
    }

    public init(from decoder: any Decoder) throws {
        value = try Format.decode(from: decoder.singleValueContainer())
    }

    public func encode(to encoder: any Encoder) throws {
        var container: any SingleValueEncodingContainer = encoder.singleValueContainer()
        try Format.encode(value, to: &container)
    }
}

extension WireFormatted: Equatable where Format.Value: Equatable {}
extension WireFormatted: Hashable where Format.Value: Hashable {}

// MARK: - Date-time

/// OpenAPI's `format: date-time` as a `Date`: RFC 3339, read with or without fractional seconds
/// and with `Z` or an offset (`2024-05-17T10:00:00Z`, `2024-05-17T10:00:00.123456-03:00`), written
/// in UTC with milliseconds (`2024-05-17T13:00:00.000Z`), as JavaScript's `toISOString` does.
public enum DateTimeFormat: WireFormat {
    public static func decode(from container: any SingleValueDecodingContainer) throws -> Date {
        let text = try container.decode(String.self)
        guard let date = parse(text) else {
            throw DecodingError.dataCorruptedError(in: container, debugDescription: "\"\(text)\" is not an ISO 8601 date-time.")
        }
        return date
    }

    public static func encode(_ value: Date, to container: inout any SingleValueEncodingContainer) throws {
        try container.encode(string(from: value))
    }

    /// The instant written in `text`, or `nil` when it is not an RFC 3339 date-time.
    public static func parse(_ text: String) -> Date? {
        let characters = Array(text.utf8)
        guard characters.count >= 20,
              characters[4] == UInt8(ascii: "-"), characters[7] == UInt8(ascii: "-"),
              characters[10] == UInt8(ascii: "T") || characters[10] == UInt8(ascii: "t"),
              characters[13] == UInt8(ascii: ":"), characters[16] == UInt8(ascii: ":"),
              let year = CalendarMath.digits(characters[0..<4]),
              let month = CalendarMath.digits(characters[5..<7]),
              let day = CalendarMath.digits(characters[8..<10]),
              let hour = CalendarMath.digits(characters[11..<13]),
              let minute = CalendarMath.digits(characters[14..<16]),
              let second = CalendarMath.digits(characters[17..<19]),
              CalendarDate(year: year, month: month, day: day) != nil,
              hour < 24, minute < 60, second < 60
        else { return nil }

        var index = 19
        var fraction = 0.0
        if characters[index] == UInt8(ascii: ".") {
            let start = index + 1
            index = start
            while index < characters.count, (UInt8(ascii: "0")...UInt8(ascii: "9")).contains(characters[index]) {
                index += 1
            }
            guard index > start, let value = Double("0." + String(decoding: characters[start..<index], as: UTF8.self))
            else { return nil }
            fraction = value
        }

        guard index < characters.count else { return nil }
        var offsetSeconds = 0
        switch characters[index] {
        case UInt8(ascii: "Z"), UInt8(ascii: "z"):
            guard index + 1 == characters.count else { return nil }
        case UInt8(ascii: "+"), UInt8(ascii: "-"):
            guard index + 6 == characters.count, characters[index + 3] == UInt8(ascii: ":"),
                  let offsetHour = CalendarMath.digits(characters[(index + 1)..<(index + 3)]),
                  let offsetMinute = CalendarMath.digits(characters[(index + 4)..<(index + 6)]),
                  offsetHour < 24, offsetMinute < 60
            else { return nil }
            let sign = characters[index] == UInt8(ascii: "+") ? 1 : -1
            offsetSeconds = sign * (offsetHour * 3600 + offsetMinute * 60)
        default:
            return nil
        }

        let days = CalendarMath.daysSinceEpoch(year: year, month: month, day: day)
        let seconds = days * 86_400 + hour * 3600 + minute * 60 + second - offsetSeconds
        return Date(timeIntervalSince1970: Double(seconds) + fraction)
    }

    /// `date` in UTC with milliseconds: `2024-05-17T13:00:00.000Z`. Anything finer than a
    /// millisecond is cut, never rounded up, as JavaScript's `Date` and Kotlin's `Instant` do.
    public static func string(from date: Date) -> String {
        let (seconds, millisecond) = floorDivision(Int(epochMilliseconds(of: date)), 1000)
        let (days, secondOfDay) = floorDivision(seconds, 86_400)
        let civil = CalendarMath.civil(fromDaysSinceEpoch: days)
        return CalendarMath.padded(civil.year, width: 4) + "-" + CalendarMath.padded(civil.month, width: 2) + "-"
            + CalendarMath.padded(civil.day, width: 2) + "T" + CalendarMath.padded(secondOfDay / 3600, width: 2) + ":"
            + CalendarMath.padded(secondOfDay % 3600 / 60, width: 2) + ":" + CalendarMath.padded(secondOfDay % 60, width: 2)
            + "." + CalendarMath.padded(millisecond, width: 3) + "Z"
    }

    /// The milliseconds since 1970 of `date`, finer digits cut. The interval is first rounded to
    /// the microsecond, so a `Double` that holds `.123` as `.12299999` still reads `123`.
    static func epochMilliseconds(of date: Date) -> Int64 {
        let microseconds = Int64((date.timeIntervalSince1970 * 1_000_000).rounded())
        let remainder = ((microseconds % 1000) + 1000) % 1000
        return (microseconds - remainder) / 1000
    }

    private static func floorDivision(_ dividend: Int, _ divisor: Int) -> (quotient: Int, remainder: Int) {
        let remainder = ((dividend % divisor) + divisor) % divisor
        return ((dividend - remainder) / divisor, remainder)
    }
}

// MARK: - Decimal

/// A `Decimal` that reads a JSON number or a numeric string and writes a JSON number: for
/// `type: number, format: decimal`.
///
/// A number is read through its shortest `Double` spelling, so `19.99` is `19.99` and not
/// `19.989999…`; past 15–17 significant digits only a string keeps every digit.
public enum DecimalFormat: WireFormat {
    public static func decode(from container: any SingleValueDecodingContainer) throws -> Decimal {
        try DecimalParsing.decode(from: container)
    }

    public static func encode(_ value: Decimal, to container: inout any SingleValueEncodingContainer) throws {
        try container.encode(value)
    }
}

/// A `Decimal` that reads a JSON number or a numeric string and writes a string (`"19.99"`): for
/// `type: string, format: decimal`, the form that keeps every digit of money on the wire.
public enum DecimalStringFormat: WireFormat {
    public static func decode(from container: any SingleValueDecodingContainer) throws -> Decimal {
        try DecimalParsing.decode(from: container)
    }

    public static func encode(_ value: Decimal, to container: inout any SingleValueEncodingContainer) throws {
        try container.encode(DecimalParsing.string(from: value))
    }
}

/// Reading decimals strictly: the whole text must be a number, `12abc` is not `12`.
public enum DecimalParsing: Sendable {
    /// The number in `text` (`-12`, `19.99`, `1.5e3`), or `nil` when any of it is not a number.
    public static func decimal(from text: String) -> Decimal? {
        let characters = Array(text.utf8)
        var index = 0
        func digits() -> Int {
            let start = index
            while index < characters.count, (UInt8(ascii: "0")...UInt8(ascii: "9")).contains(characters[index]) {
                index += 1
            }
            return index - start
        }
        if index < characters.count, characters[index] == UInt8(ascii: "-") { index += 1 }
        guard digits() > 0 else { return nil }
        if index < characters.count, characters[index] == UInt8(ascii: ".") {
            index += 1
            guard digits() > 0 else { return nil }
        }
        if index < characters.count, characters[index] == UInt8(ascii: "e") || characters[index] == UInt8(ascii: "E") {
            index += 1
            if index < characters.count, characters[index] == UInt8(ascii: "+") || characters[index] == UInt8(ascii: "-") {
                index += 1
            }
            guard digits() > 0 else { return nil }
        }
        guard index == characters.count else { return nil }
        return Decimal(string: text, locale: Locale(identifier: "en_US_POSIX"))
    }

    /// `number` in plain digits, as the query and the issue params write it: `1` for `1.0`, `2.5`,
    /// `0.0000001` for `1e-07`. Read through its shortest spelling, so `0.1` stays `0.1`.
    public static func string(from number: Double) -> String {
        guard number.isFinite else { return "\(number)" }
        if number.rounded() == number, abs(number) < 1e15 {
            return String(Int64(number))
        }
        guard let value = decimal(from: "\(number)"), !value.isNaN else { return "\(number)" }
        return string(from: value)
    }

    /// `value` written with a dot and no grouping, whatever the device's locale: `1234.5`.
    public static func string(from value: Decimal) -> String {
        var value = value
        return NSDecimalString(&value, Locale(identifier: "en_US_POSIX"))
    }

    static func decode(from container: any SingleValueDecodingContainer) throws -> Decimal {
        if let text = try? container.decode(String.self) {
            guard let value = decimal(from: text) else {
                throw DecodingError.dataCorruptedError(in: container, debugDescription: "\"\(text)\" is not a decimal number.")
            }
            return value
        }
        let number = try container.decode(Double.self)
        guard number.isFinite, let value = decimal(from: "\(number)") else {
            throw DecodingError.dataCorruptedError(in: container, debugDescription: "\(number) is not a finite decimal number.")
        }
        return value
    }
}

// MARK: - Container helpers

extension KeyedDecodingContainer {
    /// The member under `key`, read in `format`.
    public func decode<Format: WireFormat>(_ format: Format.Type, forKey key: Key) throws -> Format.Value {
        try decode(WireFormatted<Format>.self, forKey: key).value
    }

    /// The member under `key`, read in `format`; `nil` when the key is missing or `null`.
    public func decodeIfPresent<Format: WireFormat>(_ format: Format.Type, forKey key: Key) throws -> Format.Value? {
        try decodeIfPresent(WireFormatted<Format>.self, forKey: key)?.value
    }
}

extension KeyedEncodingContainer {
    /// Writes `value` under `key` in `format`.
    public mutating func encode<Format: WireFormat>(_ value: Format.Value, format: Format.Type, forKey key: Key) throws {
        try encode(WireFormatted<Format>(value), forKey: key)
    }

    /// Writes `value` under `key` in `format`, or leaves the key out when it is `nil`.
    public mutating func encodeIfPresent<Format: WireFormat>(
        _ value: Format.Value?, format: Format.Type, forKey key: Key
    ) throws {
        guard let value else { return }
        try encode(WireFormatted<Format>(value), forKey: key)
    }
}
