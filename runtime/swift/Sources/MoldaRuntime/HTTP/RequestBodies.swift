import Foundation

/// A `multipart/form-data` body, built part by part as a generated operation reads its schema's
/// properties: text parts, file parts and JSON parts. A `nil` value adds nothing, as an absent
/// property does; a list adds one part per element under the same name.
///
///     var form = MultipartFormData()
///     form.append("caption", body.caption)
///     form.append("file", data: body.file, fileName: "file")
///     request.setBody(form)
public struct MultipartFormData: Hashable, Sendable {
    /// One part: its name, the file name when it is a file, its media type and bytes.
    public struct Part: Hashable, Sendable {
        public var name: String
        public var fileName: String?
        public var mediaType: String?
        public var data: Data

        public init(name: String, fileName: String? = nil, mediaType: String? = nil, data: Data) {
            self.name = name
            self.fileName = fileName
            self.mediaType = mediaType
            self.data = data
        }
    }

    /// What separates the parts; random by default, and never inside a part.
    public let boundary: String
    public private(set) var parts: [Part] = []

    public init(boundary: String = "molda-\(UUID().uuidString.lowercased())") {
        self.boundary = boundary
    }

    /// A text part; `nil` adds nothing.
    public mutating func append(_ name: String, _ value: String?) {
        guard let value else { return }
        parts.append(Part(name: name, data: Data(value.utf8)))
    }

    /// One text part per element; `nil` adds nothing.
    public mutating func append(_ name: String, _ values: [String]?) {
        for value in values ?? [] {
            append(name, value)
        }
    }

    /// A file part; `nil` adds nothing.
    public mutating func append(
        _ name: String, data: Data?, fileName: String?, mediaType: String = "application/octet-stream"
    ) {
        guard let data else { return }
        parts.append(Part(name: name, fileName: fileName, mediaType: mediaType, data: data))
    }

    /// A part holding `value` as JSON (`application/json`); `nil` adds nothing.
    public mutating func appendJSON<Value: Encodable>(_ name: String, _ value: Value?) throws(MoldaError) {
        guard let value else { return }
        let data: Data
        do {
            data = try MoldaJSON.encoder().encode(value)
        } catch {
            throw .decoding(error)
        }
        parts.append(Part(name: name, mediaType: "application/json", data: data))
    }

    /// The `content-type` header, with the boundary.
    public var contentType: String {
        "multipart/form-data; boundary=\(boundary)"
    }

    /// The bytes on the wire (RFC 7578), CRLF line ends.
    public var body: Data {
        var data = Data()
        for part in parts {
            data.append(Data("--\(boundary)\r\n".utf8))
            var disposition = "Content-Disposition: form-data; name=\"\(Self.quoted(part.name))\""
            if let fileName = part.fileName {
                disposition += "; filename=\"\(Self.quoted(fileName))\""
            }
            data.append(Data("\(disposition)\r\n".utf8))
            if let mediaType = part.mediaType {
                data.append(Data("Content-Type: \(mediaType)\r\n".utf8))
            }
            data.append(Data("\r\n".utf8))
            data.append(part.data)
            data.append(Data("\r\n".utf8))
        }
        data.append(Data("--\(boundary)--\r\n".utf8))
        return data
    }

    /// A name or file name inside quotes: quotes, CR and LF percent-encoded, as browsers do.
    private static func quoted(_ text: String) -> String {
        text.replacingOccurrences(of: "\"", with: "%22")
            .replacingOccurrences(of: "\r", with: "%0D")
            .replacingOccurrences(of: "\n", with: "%0A")
    }
}

/// An `application/x-www-form-urlencoded` body, with the query's rules: a list repeats its name,
/// `nil` adds nothing, everything but RFC 3986's unreserved characters is percent-encoded.
///
///     var form = FormURLEncodedBody()
///     form.append("name", body.name)
///     request.setBody(form)
public struct FormURLEncodedBody: Hashable, Sendable {
    public private(set) var entries: [Entry] = []

    public struct Entry: Hashable, Sendable {
        public var name: String
        public var value: String
    }

    public init() {}

    /// `name=value`; `nil` adds nothing.
    public mutating func append(_ name: String, _ value: String?) {
        guard let value else { return }
        entries.append(Entry(name: name, value: value))
    }

    /// `name=a&name=b`; `nil` adds nothing.
    public mutating func append(_ name: String, _ values: [String]?) {
        for value in values ?? [] {
            append(name, value)
        }
    }

    /// The bytes on the wire: `name=Rex&tags=a&tags=b`.
    public var body: Data {
        Data(
            entries.map { HTTPRequest.escapeQueryComponent($0.name) + "=" + HTTPRequest.escapeQueryComponent($0.value) }
                .joined(separator: "&").utf8
        )
    }
}

extension HTTPRequest {
    /// Sends `form` as the body, with its `content-type` and boundary.
    public mutating func setBody(_ form: MultipartFormData) {
        body = form.body
        headers["content-type"] = form.contentType
    }

    /// Sends `form` as the body, as `application/x-www-form-urlencoded`.
    public mutating func setBody(_ form: FormURLEncodedBody) {
        body = form.body
        headers["content-type"] = "application/x-www-form-urlencoded"
    }
}
