import type { Chat } from '../../../preload'

/** The shared row of chats that belong to no project (main scopes these to the workspace on screen). */
export const DESK_WORKSPACE = '__desktop_chat__'

/**
 * The chats the sidebar's Favorites lists: starred or auto-added, not pinned
 * (Pinned lists those), no Conductor sub-agents, no incognito. Only chats of
 * the workspace on screen: its projects (`shownProjectIds`, the sidebar's tree,
 * which holds this workspace's projects only) and the no-project row, whose
 * chats main already scopes. A project of another workspace can still hold its
 * chats in memory (parked so its agents keep running, or loaded before a
 * switch), and its chats must never list here whatever the reason it is there.
 * Newest first by when it came in, fixed there.
 */
export function favoriteChats(all: Record<string, Chat[]>, shownProjectIds: Iterable<string>): Chat[] {
  const shown = new Set(shownProjectIds)
  const favs: Chat[] = []
  for (const [wsId, list] of Object.entries(all)) {
    if (wsId !== DESK_WORKSPACE && !shown.has(wsId)) continue
    for (const c of list)
      if (c.favorite && !c.pinned && !c.conductorParentId && !c.incognito && c.archivedAt == null)
        favs.push(c)
  }
  return favs.sort(
    (a, b) =>
      (b.favoriteAt ?? 0) - (a.favoriteAt ?? 0) || (a.title ?? '').localeCompare(b.title ?? '')
  )
}
