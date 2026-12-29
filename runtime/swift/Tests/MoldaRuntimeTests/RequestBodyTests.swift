import Foundation
import Testing
@testable import MoldaRuntime

private struct Ticket: Codable {
    var id: UUID
    var parent: UUID?

    private enum CodingKeys: String, CodingKey {
        case id, parent
    }

    init(id: UUID, parent: UUID?) {
        self.id = id
        self.parent = parent
    }

    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(UUIDFormat.self, forKey: .id)
        parent = try container.decodeIfPresent(UUIDFormat.self, forKey: .parent)
    }

    func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(id, format: UUIDFormat.self, forKey: .id)
        try container.encodeIfPresent(parent, format: UUIDFormat.self, forKey: .parent)
    }
}

@Suite("UUID format")
struct UUIDFormatTests {
    @Test func readsEitherCaseAndWritesLowercase() throws {
        let ticket = try JSONDecoder().decode(Ticket.self, from: json(#"{"id":"E621E1F8-C36C-495A-93FC-0C247A3E6E5F"}"#))
        #expect(ticket.id == UUID(uuidString: "e621e1f8-c36c-495a-93fc-0c247a3e6e5f"))
        #expect(ticket.parent == nil)
        #expect(try encodedJSON(ticket) == #"{"id":"e621e1f8-c36c-495a-93fc-0c247a3e6e5f"}"#)
    }

    @Test func refusesTextThatIsNotAUUID() {
        #expect(throws: DecodingError.self) {
            try JSONDecoder().decode(Ticket.self, from: json(#"{"id":"not-a-uuid"}"#))
        }
    }

    @Test func queryValueIsLowercase() {
        let id = UUID(uuidString: "E621E1F8-C36C-495A-93FC-0C247A3E6E5F")!
        #expect(HTTPRequest.queryValue(id) == "e621e1f8-c36c-495a-93fc-0c247a3e6e5f")
    }
}

@Suite("Request bodies")
struct RequestBodyTests {
    @Test func multipartWritesTextFileAndJSONParts() throws {
        var form = MultipartFormData(boundary: "b")
        form.append("caption", "a \"cat\"")
        form.append("missing", String?.none)
        form.append("tags", ["x", "y"])
        form.append("file", data: Data("bytes".utf8), fileName: "cat.png", mediaType: "image/png")
        form.append("none", data: nil, fileName: "none")
        try form.appendJSON("meta", ["a": 1])

        var request = HTTPRequest(method: .post, path: "/uploads")
        request.setBody(form)

        #expect(request.headers["content-type"] == "multipart/form-data; boundary=b")
        #expect(form.parts.map(\.name) == ["caption", "tags", "tags", "file", "meta"])
        #expect(text(request.body) == [
            "--b",
            #"Content-Disposition: form-data; name="caption""#,
            "",
            #"a "cat""#,
            "--b",
            #"Content-Disposition: form-data; name="tags""#,
            "",
            "x",
            "--b",
            #"Content-Disposition: form-data; name="tags""#,
            "",
            "y",
            "--b",
            #"Content-Disposition: form-data; name="file"; filename="cat.png""#,
            "Content-Type: image/png",
            "",
            "bytes",
            "--b",
            #"Content-Disposition: form-data; name="meta""#,
            "Content-Type: application/json",
            "",
            #"{"a":1}"#,
            "--b--",
            "",
        ].joined(separator: "\r\n"))
    }

    @Test func multipartQuotesNamesSafely() {
        var form = MultipartFormData(boundary: "b")
        form.append("a\"b\r\nc", "v")
        #expect(text(form.body).contains(#"name="a%22b%0D%0Ac""#))
    }

    @Test func multipartBoundariesAreRandom() {
        #expect(MultipartFormData().boundary != MultipartFormData().boundary)
    }

    @Test func formEncodesLikeTheQuery() {
        var form = FormURLEncodedBody()
        form.append("name", "Rex the dog")
        form.append("absent", String?.none)
        form.append("tags", ["a&b", "c"])

        var request = HTTPRequest(method: .post, path: "/pets")
        request.setBody(form)

        #expect(request.headers["content-type"] == "application/x-www-form-urlencoded")
        #expect(text(request.body) == "name=Rex%20the%20dog&tags=a%26b&tags=c")
    }
}
