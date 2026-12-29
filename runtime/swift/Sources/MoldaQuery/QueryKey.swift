import Foundation
import MoldaRuntime

/// What a cached answer is filed under: a path naming the read and the parameters it was asked
/// with, written the way the request writes them.
///
///     QueryKey(["role", "listRoles"], ["cursor": cursor, "limit": 20])   // role/listRoles?limit=20
///     QueryKey("role")                                                    // every read of the tag
///
/// The generator writes `[<tag identifier>, <operation name>]` as the path, so a shorter path is a
/// prefix that names a tag's reads (`invalidate(QueryKey("role"))`). A parameter is kept as its
/// text: a number in plain digits, a date-time in UTC with milliseconds, an open enum by its raw
/// value, a list one text per element in its order, `Field.null` as `"null"`; `nil` and
/// `Field.absent` are left out, as the request leaves them out. Two reads that put the same text
/// on the wire are one key.
public struct QueryKey: Hashable, Sendable, CustomStringConvertible {
    /// The read's name, from the widest group in: `["role", "listRoles"]`.
    public let path: [String]
    /// Each parameter's text, one entry per list element.
    public let parameters: [String: [String]]

    public init(_ path: [String], _ parameters: [String: (any Sendable)?] = [:]) {
        self.path = path
        var written: [String: [String]] = [:]
        for (name, value) in parameters {
            guard let value, let texts = Self.texts(of: value) else { continue }
            written[name] = texts
        }
        self.parameters = written
    }

    /// A key, or a prefix, with no parameters: `QueryKey("role")`, `QueryKey("role", "listRoles")`.
    public init(_ path: String...) {
        self.init(path)
    }

    /// The same key one segment longer: an infinite read files its pages under
    /// `key.appending("infinite")`, still matched by the read's own prefix.
    public func appending(_ segment: String) -> QueryKey {
        QueryKey(path: path + [segment], parameters: parameters)
    }

    /// Whether `key` falls under this prefix: this path opens `key`'s, and every parameter given
    /// here has the same text there.
    public func matches(_ key: QueryKey) -> Bool {
        guard key.path.count >= path.count, Array(key.path.prefix(path.count)) == path else { return false }
        return parameters.allSatisfy { name, texts in key.parameters[name] == texts }
    }

    /// `role/listRoles?limit=20&status=active&status=invited`: names sorted, a list repeated.
    public var description: String {
        let query = parameters.keys.sorted().flatMap { name in parameters[name, default: []].map { "\(name)=\($0)" } }
        return path.joined(separator: "/") + (query.isEmpty ? "" : "?" + query.joined(separator: "&"))
    }

    private init(path: [String], parameters: [String: [String]]) {
        self.path = path
        self.parameters = parameters
    }

    /// The texts a parameter is written as, or `nil` when it is not written at all.
    static func texts(of value: Any) -> [String]? {
        switch value {
        case let field as any QueryKeyField:
            return field.queryKeyTexts
        case is Data:
            // Bytes are one base64 text, never a list of numbers.
            return [text(of: value)]
        case let values as [Any]:
            return values.map { text(of: $0) }
        default:
            return [text(of: value)]
        }
    }

    static func text(of value: Any) -> String {
        switch value {
        case let text as String: text
        case let flag as Bool: flag ? "true" : "false"
        case let number as Double: HTTPRequest.queryValue(number)
        case let number as Float: HTTPRequest.queryValue(number)
        case let number as Decimal: HTTPRequest.queryValue(number)
        case let date as Date: HTTPRequest.queryValue(date)
        case let uuid as UUID: HTTPRequest.queryValue(uuid)
        case let data as Data: HTTPRequest.queryValue(data)
        case let open as any OpenEnum: "\(open.rawValue)"
        case let optional as any QueryKeyOptional: optional.queryKeyText ?? "null"
        default: String(describing: value)
        }
    }
}

/// A `Field` parameter: absent is not written, null is `"null"`, a value is its text.
private protocol QueryKeyField {
    var queryKeyTexts: [String]? { get }
}

extension Field: QueryKeyField {
    fileprivate var queryKeyTexts: [String]? {
        switch self {
        case .absent: nil
        case .null: ["null"]
        case .value(let value): QueryKey.texts(of: value)
        }
    }
}

/// An optional inside a list (`[Int?]`): `nil` is `"null"`, as the query writes it.
private protocol QueryKeyOptional {
    var queryKeyText: String? { get }
}

extension Optional: QueryKeyOptional {
    fileprivate var queryKeyText: String? {
        map { QueryKey.text(of: $0) }
    }
}
