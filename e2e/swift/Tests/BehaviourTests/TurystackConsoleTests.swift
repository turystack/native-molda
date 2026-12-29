import Foundation
import MoldaRuntime
import Testing
import TurystackConsole

@Suite("turystack-console.json")
struct TurystackConsoleTests {
    @Test func theFacadeHasEveryTagAndAListCallWorks() async throws {
        let transport = StubTransport(body: #"""
        {"data":[],"meta":{"limit":10,"page":2,"total_items":11,"total_pages":2,"mode":"page"}}
        """#)
        let api = AcmeConsoleApi(configuration: configuration(transport))

        let roles = try await api.role.getConsoleRoles(limit: .variant1(10), page: .variant2("2"), sort: "-created_at")

        #expect(roles.data.isEmpty)
        guard case .page(let meta) = roles.meta else {
            Issue.record("expected page metadata, got \(roles.meta)")
            return
        }
        #expect(meta.totalItems == 11)
        #expect(meta.mode == .page)
        #expect(transport.request?.path == "/api/v1/console/roles")
        #expect(transport.request?.queryString == "limit=10&page=2&sort=-created_at")
        _ = [api.invitation, api.member, api.organization, api.password, api.permission, api.profile, api.role,
             api.session, api.verification, api.workspace] as [any Sendable]
    }

    @Test func cursorMetadataIsPickedByItsMode() throws {
        let response = try decode(GetConsoleRolesResponse.self, #"{"data":[],"meta":{"limit":10,"mode":"cursor","next_cursor":"abc"}}"#)

        guard case .cursor(let meta) = response.meta else {
            Issue.record("expected cursor metadata, got \(response.meta)")
            return
        }
        #expect(meta.hasMore == false, "the default applies when the key is missing")
        #expect(meta.nextCursor == "abc")

        // A mode this build does not know decodes as the union's unknown case, never a failure.
        let newer = try decode(GetConsoleRolesResponse.self, #"{"data":[],"meta":{"mode":"offset","offset":20}}"#)
        guard case .unknown = newer.meta else {
            Issue.record("expected unknown metadata, got \(newer.meta)")
            return
        }
    }

    @Test func aPatchBodySendsNullToClearAndValidatesItsPattern() async throws {
        let transport = StubTransport(status: 204)
        let api = AcmeConsoleApi(configuration: configuration(transport, validateRequests: true))

        let invalid = await moldaError { try await api.profile.patchConsoleProfile(body: PatchConsoleProfileBody(phone: .value("123"))) }
        guard case .validation(let issues) = invalid else {
            Issue.record("expected a validation error, got \(String(describing: invalid))")
            return
        }
        #expect(issues.map(\.code) == ["invalid_format"])
        #expect(transport.requests.isEmpty)

        _ = await moldaError { try await api.profile.patchConsoleProfile(body: PatchConsoleProfileBody(phone: .null)) }
        #expect(text(transport.request?.body) == #"{"phone":null}"#)
    }
}
