/**
 * Archived chats (main/chat-archive.ts) are kept whole and left out of every list: Recents,
 * Pinned, Favorites, a project's chats, Chats, the default chat a project opens on. They stay in
 * the store so the chat on screen keeps its desk and the Archived view can open one; the lists ask
 * this. A message sent to one brings it back (main), so a working chat is never hidden.
 */
export function isArchived(c: { archivedAt?: number | null }): boolean {
  return c.archivedAt != null
}

/** For `.filter`: the chats a list shows. */
export function listed(c: { archivedAt?: number | null }): boolean {
  return c.archivedAt == null
}
