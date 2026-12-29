import Foundation
import MoldaRuntime
import SwiftNames
import Testing

@Suite("swift-names.yaml")
struct SwiftNamesTests {
    @Test func aRequestBodyLeavesReadOnlyPropertiesOutAndKeywordsWork() async throws {
        let transport = StubTransport(status: 201, body: #"""
        {"id":"0f8fad5b-d9cb-469f-a165-70867728950e","default":true,"owner":{"created_at":"2026-01-01T10:00:00Z","name":"Ana"},"state":"unknown"}
        """#)
        let api = SwiftNamesApi(configuration: configuration(transport))
        let body = AccountRequest(default: true, protocol: .null, owner: OwnerRequest(name: "Ana"), state: .active, password: "12345678")

        let account = try await api.default.createAccount(date: "today", body: body, protocol: "https")

        #expect(account.id == UUID(uuidString: "0F8FAD5B-D9CB-469F-A165-70867728950E"))
        #expect(account.default)
        #expect(account.state == .unknownValue, "a value spelled `unknown` is a known case")
        #expect(account.owner.createdAt == Date(timeIntervalSince1970: 1_767_261_600))
        #expect(transport.request?.queryString == "protocol=https")
        #expect(transport.request?.headers["Date"] == "today")
        #expect(try JSONDecoder().decode(JSONValue.self, from: transport.request?.body ?? Data())
            == ["default": true, "protocol": nil, "owner": ["name": "Ana"], "state": "active", "password": "12345678"])
    }

    @Test func anUnknownValueResolvesToTheFallback() throws {
        let state = try decode(AccountState.self, #""gone""#)

        #expect(state == .unknown("gone"))
        #expect(state.resolved == .active)
        #expect(AccountState.fallbackValue.rawValue == "fallback")
    }

    @Test func anArrayBodyIsValidatedAndDateTimesComeBack() async throws {
        let transport = StubTransport(body: #"["2026-01-01T10:00:00Z"]"#)
        let api = SwiftNamesApi(configuration: configuration(transport, validateRequests: true))
        let owner = OwnerRequest(name: "Ana")
        let account = AccountRequest(default: false, owner: owner, state: .active)

        let tooMany = await moldaError { try await api.default.replaceAccounts(self: 3, body: [account, account, account]) }
        guard case .validation(let issues) = tooMany else {
            Issue.record("expected a validation error, got \(String(describing: tooMany))")
            return
        }
        #expect(issues == [ValidationIssue(path: [], code: "too_big", params: ["origin": "array", "maximum": "2", "inclusive": "true"])])

        let badOwner = AccountRequest(default: false, owner: OwnerRequest(name: "A very long name"), state: .active)
        let nested = await moldaError { try await api.default.replaceAccounts(self: 3, body: [account, badOwner]) }
        guard case .validation(let nestedIssues) = nested else {
            Issue.record("expected a validation error, got \(String(describing: nested))")
            return
        }
        #expect(nestedIssues.map(\.dottedPath) == ["1.owner.name"])
        #expect(transport.requests.isEmpty)

        let dates = try await api.default.replaceAccounts(self: 3, body: [account])
        #expect(dates == [Date(timeIntervalSince1970: 1_767_261_600)])
        #expect(transport.request?.path == "/accounts/3")
        #expect(transport.request?.method == .put)
    }

    @Test func aFormBodyIsURLEncoded() async throws {
        let transport = StubTransport(status: 204)
        let api = SwiftNamesApi(configuration: configuration(transport, validateRequests: true))

        try await api.session.signIn(body: SignInBody(userName: "ana maria", scopes: ["a", "b"], remember: true))

        #expect(transport.request?.headers["content-type"] == "application/x-www-form-urlencoded")
        #expect(text(transport.request?.body) == "user_name=ana%20maria&scopes=a&scopes=b&remember=true")

        let error = await moldaError { try await api.session.signIn(body: SignInBody(userName: "")) }
        #expect(error?.isUnexpected == false)
        guard case .validation = error else {
            Issue.record("expected a validation error, got \(String(describing: error))")
            return
        }
    }
}
