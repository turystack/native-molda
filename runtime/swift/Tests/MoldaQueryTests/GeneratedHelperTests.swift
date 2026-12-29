import Foundation
import Testing
@testable import MoldaQuery
import MoldaRuntime

// The helpers molda/swift-query writes on each tag API, one line each, as ARCHITECTURE.md
// ("The generated helpers") shows them: this file proves they compile and work as written.

private struct RoleList: Sendable, Equatable {
    var data: [String]
    var nextCursor: String?
}

private struct RoleApi: Sendable {
    let pages: [String: RoleList]

    func listRoles(cursor: String? = nil, limit: Int? = nil) async throws(MoldaError) -> RoleList {
        guard let page = pages[cursor ?? ""] else { throw .api(ApiError(status: 404, message: "No page")) }
        return page
    }

    func createRole(body: String) async throws(MoldaError) -> String { body }
}

// The generator writes these in an `extension <Tag>Api` of their own file.
extension RoleApi {
    public func listRolesQuery(cursor: String? = nil, limit: Int? = nil) -> QueryRequest<RoleList> {
        QueryRequest(key: QueryKey(["role", "listRoles"], ["cursor": cursor, "limit": limit])) { try await self.listRoles(cursor: cursor, limit: limit) }
    }

    public func listRolesInfiniteQuery(limit: Int? = nil) -> InfiniteQueryRequest<RoleList, String> {
        InfiniteQueryRequest(
            key: QueryKey(["role", "listRoles", "infinite"], ["limit": limit]),
            fetch: { cursor in try await self.listRoles(cursor: cursor, limit: limit) },
            nextCursor: { response in response.nextCursor },
            items: { response in response.data }
        )
    }

    public func createRoleMutation(invalidates: [QueryKey] = [QueryKey("role")]) -> MutationRequest<String, String> {
        MutationRequest(invalidates: invalidates) { body in try await self.createRole(body: body) }
    }
}

@Suite("Generated helpers", .serialized)
@MainActor
struct GeneratedHelperTests {
    private let api = RoleApi(pages: ["": RoleList(data: ["admin"], nextCursor: "2"), "2": RoleList(data: ["member"], nextCursor: nil)])

    @Test func aReadAPagedReadAndAWriteAreOneLineEach() async throws {
        let clock = TestClock()
        let client = QueryClient.testing(clock: clock)
        #expect(api.listRolesQuery(limit: 20).key.description == "role/listRoles?limit=20")

        let roles = client.query(api.listRolesQuery(limit: 20))
        let observingRoles = Task { await roles.observe() }
        let pages = client.infiniteQuery(api.listRolesInfiniteQuery(limit: 20))
        let observingPages = Task { await pages.observe() }
        await settle()
        #expect(roles.state.data == RoleList(data: ["admin"], nextCursor: "2"))
        await pages.fetchNextPage()
        #expect(pages.state.items == ["admin", "member"])

        // The request's own invalidates, the tag, unless the call names others.
        let create = client.mutation(api.createRoleMutation())
        #expect(try await create.perform("guest") == "guest")
        #expect(client.getQueryState(QueryKey(["role", "listRoles"], ["limit": 20]), as: RoleList.self)?.isFetching == true)
        observingRoles.cancel()
        observingPages.cancel()
        await settle()
    }
}
