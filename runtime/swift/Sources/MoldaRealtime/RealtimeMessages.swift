import Foundation
import MoldaRuntime

/// The AppSync Events WebSocket protocol, as its developer guide writes it
/// (https://docs.aws.amazon.com/appsync/latest/eventapi/event-api-websocket-protocol.html).
enum RealtimeMessages {
    /// The subprotocol every connection offers.
    static let subprotocol = "aws-appsync-event-ws"

    /// `header-<base64url of the authorization JSON, without padding>`.
    static func authorizationSubprotocol(_ headers: [String: String]) -> String {
        "header-" + base64URL(json(.object(headers.mapValues { .string($0) })))
    }

    static func connectionInit() -> String {
        json(.object(["type": .string("connection_init")]))
    }

    static func subscribe(id: String, channel: String, authorization: [String: String]) -> String {
        json(.object([
            "type": .string("subscribe"),
            "id": .string(id),
            "channel": .string(channel),
            "authorization": .object(authorization.mapValues { .string($0) }),
        ]))
    }

    static func unsubscribe(id: String) -> String {
        json(.object(["type": .string("unsubscribe"), "id": .string(id)]))
    }

    /// One frame from the server, read loosely: what the client acts on.
    struct Incoming {
        var type: String
        var id: String?
        var connectionTimeoutMs: Int?
        var events: [JSONValue]
        var errors: [(errorType: String, message: String)]

        init?(_ text: String) {
            guard let value = try? MoldaJSON.decoder().decode(JSONValue.self, from: Data(text.utf8)),
                  let object = value.objectValue,
                  let type = object["type"]?.stringValue
            else { return nil }
            self.type = type
            self.id = object["id"]?.stringValue
            self.connectionTimeoutMs = object["connectionTimeoutMs"]?.integerValue
            // `event` is a list of JSON texts in the guide's example; a single text or a value
            // as it stands is read too.
            switch object["event"] {
            case .array(let elements): self.events = elements.map(Self.event)
            case .some(let element): self.events = [Self.event(element)]
            case .none: self.events = []
            }
            self.errors = (object["errors"]?.arrayValue ?? []).map { error in
                (error["errorType"]?.stringValue ?? "", error["message"]?.stringValue ?? "")
            }
        }

        private static func event(_ element: JSONValue) -> JSONValue {
            guard case .string(let text) = element else { return element }
            return (try? MoldaJSON.decoder().decode(JSONValue.self, from: Data(text.utf8))) ?? element
        }
    }

    static func json(_ value: JSONValue) -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return (try? encoder.encode(value)).map { String(decoding: $0, as: UTF8.self) } ?? "{}"
    }

    static func base64URL(_ text: String) -> String {
        Data(text.utf8).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}

extension JSONValue {
    fileprivate subscript(key: String) -> JSONValue? {
        objectValue?[key]
    }
}
