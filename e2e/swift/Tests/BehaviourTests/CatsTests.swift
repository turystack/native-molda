import Cats
import Foundation
import MoldaRuntime
import Testing

@Suite("cats.yaml")
struct CatsTests {
    @Test func anInvalidCatDecodesAndReportsZodIssues() throws {
        let cat = try decode(Cat.self, #"{"pet_type":"cat","name":"1","lives":12,"nicknames":["a","b","c","d"]}"#)

        #expect(cat.hunts == true, "the default applies when the key is missing")
        #expect(cat.birthDate == nil)

        let result = Validation.safeParse(cat)
        #expect(!result.isSuccess)
        #expect(result.issues == [
            ValidationIssue(path: ["name"], code: "too_small", params: ["origin": "string", "minimum": "2", "inclusive": "true"]),
            ValidationIssue(path: ["name"], code: "invalid_format", params: ["format": "regex", "origin": "string", "pattern": "^[A-Za-z ]+$"]),
            ValidationIssue(path: ["lives"], code: "too_big", params: ["origin": "number", "maximum": "9", "inclusive": "true"]),
            ValidationIssue(path: ["nicknames"], code: "too_big", params: ["origin": "array", "maximum": "3", "inclusive": "true"]),
        ])
    }

    @Test func aValidCatPassesAndRoundTrips() throws {
        let source = #"{"birth_date":"2020-02-29","hunts":false,"lives":7,"name":"Tom","pet_type":"cat"}"#
        let cat = try decode(Cat.self, source)

        #expect(Validation.safeParse(cat).isSuccess)
        #expect(cat.birthDate == CalendarDate(year: 2020, month: 2, day: 29))
        #expect(try encodedJSON(cat) == source)
    }

    @Test func theDiscriminatorPicksTheVariantAndAnUnknownOneIsKept() throws {
        let pets = try decode([Pet].self, #"[{"pet_type":"dog","name":"Rex","breed":"husky"},{"pet_type":"bird","name":"Tweety"}]"#)

        guard case .dog(let dog) = pets[0] else {
            Issue.record("expected a dog, got \(pets[0])")
            return
        }
        #expect(dog.breed == .unknown("husky"))
        #expect(!dog.breed.isKnown)

        guard case .unknown(let raw) = pets[1] else {
            Issue.record("expected an unknown pet, got \(pets[1])")
            return
        }
        #expect(raw["pet_type"] == "bird")
        #expect(try encodedJSON(pets[1]) == #"{"name":"Tweety","pet_type":"bird"}"#)

        #expect(Validation.safeParse(pets[0]).issues == [
            ValidationIssue(path: ["breed"], code: "invalid_value", params: ["values": "labrador|poodle|mutt"]),
        ])
    }

    @Test func a422WithAProblemBodyIsAnApiErrorWithItsCode() async throws {
        let transport = StubTransport(
            status: 422,
            body: #"{"status_code":422,"code":"pet.invalid","message":"Invalid pet","errors":[{"path":"name","code":"too_small","message":"Too short"}]}"#
        )
        let api = CatsApi(configuration: configuration(transport))
        let pet = Pet.cat(Cat(petType: "cat", name: "Tom", lives: 7))

        let error = await moldaError { try await api.pet.createPet(body: pet) }

        guard case .api(let apiError) = error else {
            Issue.record("expected an API error, got \(String(describing: error))")
            return
        }
        #expect(apiError.status == 422)
        #expect(apiError.code == "pet.invalid")
        #expect(apiError.fieldErrors == [FieldError(path: "name", code: "too_small", message: "Too short")])
        #expect(error?.isUnexpected == false)
        let sent = try JSONDecoder().decode(JSONValue.self, from: transport.request?.body ?? Data())
        #expect(sent == ["hunts": true, "lives": 7, "name": "Tom", "pet_type": "cat"])
        #expect(transport.request?.headers["content-type"] == "application/json")
    }

    @Test func anInvalidBodyIsNeverSentWhenRequestsAreValidated() async throws {
        let transport = StubTransport(status: 201, body: "{}")
        let api = CatsApi(configuration: configuration(transport, validateRequests: true))

        let error = await moldaError { try await api.pet.createPet(body: .cat(Cat(petType: "cat", name: "T", lives: 7))) }

        guard case .validation(let issues) = error else {
            Issue.record("expected a validation error, got \(String(describing: error))")
            return
        }
        #expect(issues.map(\.path) == [["name"]])
        #expect(transport.requests.isEmpty)
    }

    @Test func getPetEscapesTheUUIDInThePath() async throws {
        let transport = StubTransport(body: #"{"pet_type":"cat","name":"Tom","lives":7}"#)
        let api = CatsApi(configuration: configuration(transport))
        let id = UUID(uuidString: "E621E1F8-C36C-495A-93FC-0C247A3E6E5F")!

        let pet = try await api.pet.getPet(petId: id)

        #expect(transport.request?.path == "/pets/e621e1f8-c36c-495a-93fc-0c247a3e6e5f")
        #expect(transport.request?.method == .get)
        #expect(transport.request?.isIdempotent == true)
        guard case .cat(let cat) = pet else {
            Issue.record("expected a cat, got \(pet)")
            return
        }
        #expect(cat.name == "Tom")
    }
}
