import Foundation

/// OpenAPI's `format: byte` (and a `binary` inside JSON) as `Data`: standard base64 (RFC 4648
/// section 4, `+` and `/`) with `=` padding, as Kotlin's `Base64ByteArraySerializer` and the web
/// write it. Generated code names this format instead of relying on the decoder's
/// `dataDecodingStrategy`, so one model decodes the same through any `JSONDecoder`.
///
///     content = try container.decodeIfPresent(Base64Format.self, forKey: .content)
public enum Base64Format: WireFormat {
    public static func decode(from container: any SingleValueDecodingContainer) throws -> Data {
        let text = try container.decode(String.self)
        guard let value = Data(base64Encoded: text) else {
            throw DecodingError.dataCorruptedError(in: container, debugDescription: "\"\(text)\" is not base64.")
        }
        return value
    }

    public static func encode(_ value: Data, to container: inout any SingleValueEncodingContainer) throws {
        try container.encode(string(from: value))
    }

    /// The wire form: padded standard base64.
    public static func string(from value: Data) -> String {
        value.base64EncodedString()
    }
}

extension HTTPRequest {
    /// Bytes as a query, header, path or form value: padded standard base64, then percent-encoded
    /// like any text.
    public static func queryValue(_ value: Data) -> String {
        Base64Format.string(from: value)
    }
}
