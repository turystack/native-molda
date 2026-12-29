import Foundation
import MoldaRuntime
import Observation

/// Where an item shown before the server has it stands: on its way, or refused. An item the
/// server confirmed has no status.
public enum OptimisticStatus: String, Hashable, Sendable {
    case sending, failed
}

/// Items shown in a paged, newest-first list (a chat) before the server confirms them, each with
/// its own status. `Mutation.state` follows only the latest send; this follows every one.
///
///     let messages = OptimisticItems(
///         client: queryClient,
///         key: api.message.listMessagesInfiniteQuery(conversationId: id).key,
///         items: { $0.data },
///         replacingItems: { page, items in var page = page; page.data = items; return page },
///         id: { $0.messageId },
///         clientId: { $0.clientMessageId }
///     )
///     messages.insert(Message(messageId: key, clientMessageId: key, text: text, …))   // shown at once, .sending
///     messages.confirm(clientId: key, with: sent)                                      // replaced by the server's
///     messages.fail(clientId: key)                                                      // kept, .failed
///
/// The optimistic item is the list's own `Item` (the generated type), built by the app with the
/// client id as its id, so `id(item)` is the client id until the server's item replaces it.
/// Rules:
///
/// - `insert` puts the item first in the first loaded page (newest first) and marks it `sending`.
///   With no page loaded it is only tracked: the list shows it once its first page arrives.
/// - A refetch (an invalidation, a reconnection) replaces the pages with the server's; every item
///   still `sending` or `failed` and absent from them is put back first, newest first, so an
///   unsent message never disappears.
/// - `confirm` replaces the item whose id is the client id with the server's item and forgets
///   its status. If the server's item is already in the list (a realtime event brought it first),
///   the optimistic one is removed instead, so it is never shown twice.
/// - `upsert` is for an item the server pushed: it replaces the item with the same id, or the
///   optimistic one whose client id it carries (`clientId`), else goes first.
/// - `fail` keeps the item and marks it `failed`; `markSending` (a retry) marks it `sending`
///   again; `remove` drops it (a discard).
@MainActor @Observable
public final class OptimisticItems<Page: Sendable, Item: Sendable> {
    /// The status of every item not yet confirmed, by its client id.
    public private(set) var statuses: [String: OptimisticStatus] = [:]

    public let key: QueryKey
    @ObservationIgnored private let client: QueryClient
    @ObservationIgnored private let items: @Sendable (Page) -> [Item]
    @ObservationIgnored private let replacingItems: @Sendable (Page, [Item]) -> Page
    @ObservationIgnored private let id: @Sendable (Item) -> String
    @ObservationIgnored private let clientId: (@Sendable (Item) -> String?)?
    // The unconfirmed items, newest first, kept to put back after a refetch.
    @ObservationIgnored private var pending: [Item] = []

    public init(
        client: QueryClient,
        key: QueryKey,
        items: @escaping @Sendable (Page) -> [Item],
        replacingItems: @escaping @Sendable (Page, [Item]) -> Page,
        id: @escaping @Sendable (Item) -> String,
        clientId: (@Sendable (Item) -> String?)? = nil
    ) {
        self.client = client
        self.key = key
        self.items = items
        self.replacingItems = replacingItems
        self.id = id
        self.clientId = clientId
        client.setOverlay(for: key, owner: ObjectIdentifier(self)) { [weak self] data in
            guard let self, let pages = data as? InfinitePages<Page> else { return nil }
            return self.reapplied(to: pages)
        }
    }

    /// Stops putting unsent items back after a refetch (the screen that owned them went away).
    public func close() {
        client.removeOverlay(for: key, owner: ObjectIdentifier(self))
    }

    /// The status of `item`; `nil` once the server confirmed it (or it never was optimistic).
    public func status(of item: Item) -> OptimisticStatus? {
        statuses[id(item)]
    }

    /// Shows `item` first, `sending`.
    public func insert(_ item: Item) {
        let itemId = id(item)
        pending.removeAll { id($0) == itemId }
        pending.insert(item, at: 0)
        statuses[itemId] = .sending
        edit { lists in
            lists = lists.map { $0.filter { self.id($0) != itemId } }
            lists[0].insert(item, at: 0)
        }
    }

    /// The server took the item sent as `clientId`: its own item replaces the optimistic one.
    public func confirm(clientId: String, with serverItem: Item) {
        forget(clientId)
        let serverId = id(serverItem)
        edit { lists in
            let alreadyThere = serverId != clientId && lists.contains { $0.contains { self.id($0) == serverId } }
            if alreadyThere {
                lists = lists.map { $0.filter { self.id($0) != clientId } }
            } else if lists.contains(where: { $0.contains { self.id($0) == clientId } }) {
                lists = lists.map { $0.map { self.id($0) == clientId ? serverItem : $0 } }
            } else {
                lists[0].insert(serverItem, at: 0)
            }
        }
    }

    /// The send of `clientId` failed: the item stays, marked `failed`.
    public func fail(clientId: String) {
        guard statuses[clientId] != nil else { return }
        statuses[clientId] = .failed
    }

    /// The item of `clientId` is sent again (a retry): `sending`.
    public func markSending(clientId: String) {
        guard statuses[clientId] != nil else { return }
        statuses[clientId] = .sending
    }

    /// Drops the item of `clientId` (a discard).
    public func remove(clientId: String) {
        forget(clientId)
        edit { lists in lists = lists.map { $0.filter { self.id($0) != clientId } } }
    }

    /// An item the server pushed (a realtime event, then its fetch): replaces the item with its
    /// id, or the optimistic one carrying its client id, else goes first.
    public func upsert(_ serverItem: Item) {
        if let optimisticId = clientId?(serverItem), statuses[optimisticId] != nil {
            confirm(clientId: optimisticId, with: serverItem)
            return
        }
        let serverId = id(serverItem)
        edit { lists in
            if lists.contains(where: { $0.contains { self.id($0) == serverId } }) {
                lists = lists.map { $0.map { self.id($0) == serverId ? serverItem : $0 } }
            } else {
                lists[0].insert(serverItem, at: 0)
            }
        }
    }

    // MARK: Private

    private func forget(_ clientId: String) {
        statuses.removeValue(forKey: clientId)
        pending.removeAll { id($0) == clientId }
    }

    /// Changes the cached pages' items, one list per loaded page, newest first; nothing when no
    /// page is loaded.
    private func edit(_ change: (inout [[Item]]) -> Void) {
        client.updateQueryData(key, as: InfinitePages<Page>.self) { current in
            guard var pages = current, !pages.pages.isEmpty else { return nil }
            var lists = pages.pages.map(items)
            change(&lists)
            for index in pages.pages.indices {
                pages.pages[index] = replacingItems(pages.pages[index], lists[index])
            }
            return pages
        }
    }

    /// The server's pages with every unsent item they lack put back first, newest first.
    private func reapplied(to pages: InfinitePages<Page>) -> InfinitePages<Page>? {
        guard !pending.isEmpty, let first = pages.pages.first else { return nil }
        let present = Set(pages.pages.flatMap(items).map(id))
        let missing = pending.filter { !present.contains(id($0)) }
        guard !missing.isEmpty else { return nil }
        var changed = pages
        changed.pages[0] = replacingItems(first, missing + items(first))
        return changed
    }
}
