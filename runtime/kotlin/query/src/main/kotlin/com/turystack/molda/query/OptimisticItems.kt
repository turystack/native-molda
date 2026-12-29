package com.turystack.molda.query

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

/** Where an item shown before the server has it stands: on its way, or refused. A confirmed item has no status. */
public enum class OptimisticStatus { Sending, Failed }

/**
 * Items shown in a paged, newest-first list (a chat) before the server confirms them, each with its own status.
 * [Mutation.state] follows only the latest send; this follows every one.
 *
 * ```kotlin
 * val messages = OptimisticItems<MessagePage, Message>(
 *     queryClient,
 *     api.message.listMessagesInfiniteQuery(conversationId = id).key,
 *     items = { it.data },
 *     replacingItems = { page, items -> page.copy(data = items) },
 *     id = { it.messageId },
 *     clientId = { it.clientMessageId },
 * )
 * messages.insert(Message(messageId = key, clientMessageId = key, text = text, …))   // shown at once, Sending
 * messages.confirm(key, sent)                                                         // replaced by the server's
 * messages.fail(key)                                                                  // kept, Failed
 * ```
 *
 * The optimistic item is the list's own `Item` (the generated type), built by the app with the client id as its id, so
 * `id(item)` is the client id until the server's item replaces it. The rules are Swift's `OptimisticItems`:
 *
 * - [insert] puts the item first in the first loaded page and marks it `Sending`; with no page loaded it is only
 *   tracked, and the list shows it once its first page arrives.
 * - A refetch replaces the pages with the server's; every item still `Sending` or `Failed` and absent from them is put
 *   back first, newest first.
 * - [confirm] replaces the item whose id is the client id with the server's and forgets its status; if the server's
 *   item is already in the list (a realtime event brought it first), the optimistic one is removed instead.
 * - [upsert] is for an item the server pushed: it replaces the item with the same id, or the optimistic one whose
 *   client id it carries ([clientId]), else goes first.
 * - [fail] marks it `Failed`, [markSending] (a retry) `Sending` again, [remove] drops it (a discard).
 *
 * Safe from any thread.
 */
public class OptimisticItems<Page, Item>(
    private val client: QueryClient,
    public val key: QueryKey,
    private val items: (Page) -> List<Item>,
    private val replacingItems: (Page, List<Item>) -> Page,
    private val id: (Item) -> String,
    private val clientId: ((Item) -> String?)? = null,
) {
    private val lock = Any()
    private val mutableStatuses = MutableStateFlow<Map<String, OptimisticStatus>>(emptyMap())

    // The unconfirmed items, newest first, kept to put back after a refetch.
    private val pending = ArrayList<Item>()

    /** The status of every item not yet confirmed, by its client id. */
    public val statuses: StateFlow<Map<String, OptimisticStatus>> = mutableStatuses.asStateFlow()

    init {
        client.setOverlay(key, this) { data ->
            @Suppress("UNCHECKED_CAST")
            (data as? InfinitePages<Page>)?.let(::reapplied)
        }
    }

    /**
     * Stops putting unsent items back after a refetch: call it when the screen that owned them goes (a ViewModel's
     * `onCleared`), since the client holds this helper until then.
     */
    public fun close() {
        client.removeOverlay(key, this)
    }

    /** The status of [item]; null once the server confirmed it (or it never was optimistic). */
    public fun statusOf(item: Item): OptimisticStatus? = mutableStatuses.value[id(item)]

    /** Shows [item] first, `Sending`. */
    public fun insert(item: Item) {
        val itemId = id(item)
        synchronized(lock) {
            pending.removeAll { id(it) == itemId }
            pending.add(0, item)
        }
        mutableStatuses.update { it + (itemId to OptimisticStatus.Sending) }
        edit { lists ->
            val cleared = lists.map { list -> list.filter { id(it) != itemId } }
            listOf(listOf(item) + cleared.first()) + cleared.drop(1)
        }
    }

    /** The server took the item sent as [clientId]: its own item replaces the optimistic one. */
    public fun confirm(clientId: String, serverItem: Item) {
        forget(clientId)
        val serverId = id(serverItem)
        edit { lists ->
            val alreadyThere = serverId != clientId && lists.any { list -> list.any { id(it) == serverId } }
            when {
                alreadyThere -> lists.map { list -> list.filter { id(it) != clientId } }
                lists.any { list -> list.any { id(it) == clientId } } ->
                    lists.map { list -> list.map { if (id(it) == clientId) serverItem else it } }
                else -> listOf(listOf(serverItem) + lists.first()) + lists.drop(1)
            }
        }
    }

    /** The send of [clientId] failed: the item stays, marked `Failed`. */
    public fun fail(clientId: String) {
        mutableStatuses.update { if (clientId in it) it + (clientId to OptimisticStatus.Failed) else it }
    }

    /** The item of [clientId] is sent again (a retry): `Sending`. */
    public fun markSending(clientId: String) {
        mutableStatuses.update { if (clientId in it) it + (clientId to OptimisticStatus.Sending) else it }
    }

    /** Drops the item of [clientId] (a discard). */
    public fun remove(clientId: String) {
        forget(clientId)
        edit { lists -> lists.map { list -> list.filter { id(it) != clientId } } }
    }

    /**
     * An item the server pushed (a realtime event, then its fetch): replaces the item with its id, or the optimistic
     * one carrying its client id, else goes first.
     */
    public fun upsert(serverItem: Item) {
        val optimisticId = clientId?.invoke(serverItem)
        if (optimisticId != null && optimisticId in mutableStatuses.value) {
            confirm(optimisticId, serverItem)
            return
        }
        val serverId = id(serverItem)
        edit { lists ->
            if (lists.any { list -> list.any { id(it) == serverId } }) {
                lists.map { list -> list.map { if (id(it) == serverId) serverItem else it } }
            } else {
                listOf(listOf(serverItem) + lists.first()) + lists.drop(1)
            }
        }
    }

    private fun forget(clientId: String) {
        mutableStatuses.update { it - clientId }
        synchronized(lock) { pending.removeAll { id(it) == clientId } }
    }

    /** Changes the cached pages' items, one list per loaded page, newest first; nothing when no page is loaded. */
    private fun edit(change: (List<List<Item>>) -> List<List<Item>>) {
        client.updateQueryData<InfinitePages<Page>>(key) { current ->
            if (current == null || current.pages.isEmpty()) return@updateQueryData null
            val lists = change(current.pages.map(items))
            current.copy(pages = current.pages.mapIndexed { index, page -> replacingItems(page, lists[index]) })
        }
    }

    /** The server's pages with every unsent item they lack put back first, newest first. */
    private fun reapplied(pages: InfinitePages<Page>): InfinitePages<Page>? {
        val first = pages.pages.firstOrNull() ?: return null
        val present = pages.pages.flatMap(items).map(id).toSet()
        val missing = synchronized(lock) { pending.filter { id(it) !in present } }
        if (missing.isEmpty()) return null
        return pages.copy(pages = listOf(replacingItems(first, missing + items(first))) + pages.pages.drop(1))
    }
}
