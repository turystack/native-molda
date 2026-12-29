import Foundation

/// OpenAPI's `format: uuid` as a `UUID`: read from any 8-4-4-4-12 hex text, either case, and
/// written in lowercase (`e621e1f8-c36c-495a-93fc-0c247a3e6e5f`), as Kotlin's `Uuid` and the web
/// write it. Foundation's own `Codable` writes uppercase, so generated code names this format.
///
///     orderId = try container.decode(UUIDFormat.self, forKey: .orderId)
public enum UUIDFormat: WireFormat {
    public static func decode(from container: any SingleValueDecodingContainer) throws -> UUID {
        let text = try container.decode(String.self)
        guard let value = UUID(uuidString: text) else {
            throw DecodingError.dataCorruptedError(in: container, debugDescription: "\"\(text)\" is not a UUID.")
        }
        return value
    }

    public static func encode(_ value: UUID, to container: inout any SingleValueEncodingContainer) throws {
        try container.encode(string(from: value))
    }

    /// The wire form: lowercase hex with dashes.
    public static func string(from value: UUID) -> String {
        value.uuidString.lowercased()
    }
}

extension HTTPRequest {
    /// A UUID query, header or path value, in lowercase as the wire writes it.
    public static func queryValue(_ value: UUID) -> String {
        UUIDFormat.string(from: value)
    }
}
