import Foundation
import MoldaRuntime
import Petstore
import Testing

@Suite("petstore.yaml")
struct PetstoreTests {
    @Test func aCallThroughAStubTransportReturnsTypedData() async throws {
        let transport = StubTransport(body: #"""
        [{"id":9007199254740993,"name":"Rex","photoUrls":["https://a/1.png"],"category":{"id":1,"name":"Dogs"},"tags":[{"id":2,"name":"good"}],"status":"available"},
         {"name":"Ghost","photoUrls":[],"status":"lost"}]
        """#)
        let api = PetstoreApi(configuration: configuration(transport))

        let pets = try await api.pet.findPetsByTags(tags: ["good boy", "b&c"])

        #expect(transport.request?.queryString == "tags=good%20boy&tags=b%26c", "a list repeats its key")
        #expect(transport.request?.path == "/pet/findByTags")
        #expect(pets.count == 2)
        #expect(pets[0].id == 9_007_199_254_740_993, "an int64 beyond 2^53 survives")
        #expect(pets[0].category == Category(id: 1, name: "Dogs"))
        #expect(pets[0].tags == [Tag(id: 2, name: "good")])
        #expect(pets[0].status == .available)
        #expect(pets[1].status == .unknown("lost"))
        #expect(pets[1].id == nil)
    }

    @Test func anEnumQueryParameterIsWrittenByItsRawValue() async throws {
        let transport = StubTransport(body: "[]")
        let api = PetstoreApi(configuration: configuration(transport))

        let pets = try await api.pet.findPetsByStatus(status: .sold)

        #expect(pets.isEmpty)
        #expect(transport.request?.queryString == "status=sold")
    }

    @Test func optionalQueryParametersAreLeftOutWhenNil() async throws {
        let transport = StubTransport(body: #""token""#)
        let api = PetstoreApi(configuration: configuration(transport))

        let token = try await api.user.loginUser(username: "ana")

        #expect(token == "token")
        #expect(transport.request?.queryString == "username=ana")
    }

    @Test func aHeaderAndAnEmptyAnswer() async throws {
        let transport = StubTransport(status: 200, body: "")
        let api = PetstoreApi(configuration: configuration(transport))

        try await api.pet.deletePet(petId: 42, apiKey: "secret")

        #expect(transport.request?.method == .delete)
        #expect(transport.request?.path == "/pet/42")
        #expect(transport.request?.headers["api_key"] == "secret")
        #expect(transport.request?.isIdempotent == true)
    }

    @Test func aMapAnswerAndABinaryBody() async throws {
        let inventory = StubTransport(body: #"{"available":3,"sold":1}"#)
        #expect(try await PetstoreApi(configuration: configuration(inventory)).store.getInventory() == ["available": 3, "sold": 1])

        let upload = StubTransport(body: #"{"code":200,"message":"ok"}"#)
        let answer = try await PetstoreApi(configuration: configuration(upload)).pet.uploadFile(
            petId: 7, body: Data([0, 1, 2]), additionalMetadata: "photo"
        )

        #expect(answer.message == "ok")
        #expect(upload.request?.body == Data([0, 1, 2]))
        #expect(upload.request?.headers["content-type"] == "application/octet-stream")
        #expect(upload.request?.queryString == "additionalMetadata=photo")
    }

    @Test func dateTimesRoundTripInUTCWithMilliseconds() throws {
        let order = try decode(Order.self, #"{"id":1,"shipDate":"2026-01-01T07:00:00.123456-03:00","status":"approved"}"#)

        #expect(order.shipDate == Date(timeIntervalSince1970: 1_767_261_600.123456))
        #expect(try encodedJSON(order) == #"{"id":1,"shipDate":"2026-01-01T10:00:00.123Z","status":"approved"}"#)
    }
}
