import Foundation

/// The JSON coders the runtime reads and writes with, for an app that handles a payload itself (a
/// cached answer, a push notification, a fixture). Generated types carry their own keys and wire
/// formats, so any `JSONDecoder` reads them alike; the encoder is the one setting that matters:
/// it never escapes `/` (`"a/b"`, not `"a\/b"`), as Kotlin's `MoldaJson` and the web's
/// `JSON.stringify` write it.
///
///     let order = try MoldaJSON.decoder().decode(Order.self, from: data)
///     let body = try MoldaJSON.encoder().encode(order)
public enum MoldaJSON {
    /// A `JSONEncoder` that writes `/` as it is (`.withoutEscapingSlashes`).
    public static func encoder() -> JSONEncoder {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes]
        return encoder
    }

    /// A `JSONDecoder` as `HTTPClient` reads answers: a missing nullable key is `nil`, an unknown
    /// key is ignored.
    public static func decoder() -> JSONDecoder {
        JSONDecoder()
    }
}
