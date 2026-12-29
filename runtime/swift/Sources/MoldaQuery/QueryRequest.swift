import Foundation
import MoldaRuntime

/// A read as a value: the key its answer is cached under and how to fetch it. A generated helper
/// returns one, and needs no client to do it:
///
///     public func listRolesQuery(limit: Int? = nil) -> QueryRequest<RoleList> {
///         QueryRequest(key: QueryKey(["role", "listRoles"], ["limit": limit])) { try await self.listRoles(limit: limit) }
///     }
///
/// The cache keeps the answer as fetched; `select` maps it for one observer. A `Codable` answer
/// (every generated one) carries its own codec, so a persisting `QueryClient` keeps it across
/// launches ("Offline persistence").
public struct QueryRequest<Value: Sendable>: Sendable {
    public let key: QueryKey
    let fetch: @MainActor @Sendable () async throws -> any Sendable
    let transform: @Sendable (any Sendable) -> Value?
    let codec: QueryCodec?

    public init(key: QueryKey, fetch: @escaping @MainActor @Sendable () async throws -> Value) {
        self.key = key
        self.fetch = { try await fetch() }
        self.transform = { $0 as? Value }
        self.codec = nil
    }

    private init(
        key: QueryKey,
        fetch: @escaping @MainActor @Sendable () async throws -> any Sendable,
        transform: @escaping @Sendable (any Sendable) -> Value?,
        codec: QueryCodec?
    ) {
        self.key = key
        self.fetch = fetch
        self.transform = transform
        self.codec = codec
    }

    /// The same read, observed as a part of its answer: `request.select { $0.items }`. Observers
    /// of the same key share one cached answer whatever each selects, and it keeps the answer's
    /// codec, as the cache keeps the answer as fetched.
    public func select<Selected: Sendable>(_ selector: @escaping @Sendable (Value) -> Selected) -> QueryRequest<Selected> {
        let transform = self.transform
        return QueryRequest<Selected>(key: key, fetch: fetch, transform: { transform($0).map(selector) }, codec: codec)
    }
}

extension QueryRequest where Value: Codable {
    /// A read whose answer a persisting `QueryClient` can write through `MoldaJSON` and read back.
    public init(key: QueryKey, fetch: @escaping @MainActor @Sendable () async throws -> Value) {
        self.init(key: key, fetch: { try await fetch() }, transform: { $0 as? Value }, codec: .of(Value.self))
    }
}

/// A read answered a page at a time, by cursor (`x-pagination`): the first page is asked with a
/// `nil` cursor, the next with `nextCursor(lastPage)`, until it is `nil`.
///
///     InfiniteQueryRequest(
///         key: QueryKey(["role", "listRoles", "infinite"], ["limit": limit]),
///         fetch: { cursor in try await self.listRoles(cursor: cursor, limit: limit) },
///         nextCursor: { $0.nextCursor },
///         items: { $0.data }
///     )
public struct InfiniteQueryRequest<Page: Sendable, Item: Sendable>: Sendable {
    public let key: QueryKey
    public let fetch: @MainActor @Sendable (_ cursor: String?) async throws -> Page
    public let nextCursor: @Sendable (Page) -> String?
    public let items: @Sendable (Page) -> [Item]
    let codec: QueryCodec?

    public init(
        key: QueryKey,
        fetch: @escaping @MainActor @Sendable (_ cursor: String?) async throws -> Page,
        nextCursor: @escaping @Sendable (Page) -> String?,
        items: @escaping @Sendable (Page) -> [Item]
    ) {
        self.key = key
        self.fetch = fetch
        self.nextCursor = nextCursor
        self.items = items
        self.codec = nil
    }
}

extension InfiniteQueryRequest where Page: Codable {
    /// A paged read whose loaded pages a persisting `QueryClient` can write and read back.
    public init(
        key: QueryKey,
        fetch: @escaping @MainActor @Sendable (_ cursor: String?) async throws -> Page,
        nextCursor: @escaping @Sendable (Page) -> String?,
        items: @escaping @Sendable (Page) -> [Item]
    ) {
        self.key = key
        self.fetch = fetch
        self.nextCursor = nextCursor
        self.items = items
        self.codec = .pages(Page.self)
    }
}

/// A write as a value: what it sends, and the prefixes whose reads it changes. A generated
/// helper invalidates its tag unless told otherwise; `QueryClient.mutation` may override it.
///
///     public func createRoleMutation(invalidates: [QueryKey] = [QueryKey("role")]) -> MutationRequest<CreateRoleBody, Role> {
///         MutationRequest(invalidates: invalidates) { body in try await self.createRole(body: body) }
///     }
public struct MutationRequest<Input: Sendable, Output: Sendable>: Sendable {
    /// Invalidated once the write succeeds (or is cancelled, since it may have landed).
    public let invalidates: [QueryKey]
    public let perform: @MainActor @Sendable (Input) async throws -> Output

    public init(invalidates: [QueryKey] = [], perform: @escaping @MainActor @Sendable (Input) async throws -> Output) {
        self.invalidates = invalidates
        self.perform = perform
    }
}

/// The pages an infinite read has loaded, as the cache keeps them: each page and the cursor it
/// was asked with.
public struct InfinitePages<Page: Sendable>: Sendable {
    public var pages: [Page]
    public var cursors: [String?]

    public init(pages: [Page] = [], cursors: [String?] = []) {
        self.pages = pages
        self.cursors = cursors
    }
}
