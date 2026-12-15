import type { Chat } from '../../../preload'

/**
 * The chats the sidebar's Favorites lists: starred or auto-added, not pinned
 * (Pinned lists those), no Conductor sub-agents, no incognito. Only chats of
 * the workspace on screen: projects of another workspace keep their chat list
 * in memory while parked (so their agents keep running), and those must not
 * show here. Newest first by when it came in, fixed there.
 */
export function favoriteChats(all: Record<string, Chat[]>, parkedIds: Iterable<string>): Chat[] {
  const parked = new Set(parkedIds)
  const favs: Chat[] = []
  for (const [wsId, list] of Object.entries(all)) {
    if (parked.has(wsId)) continue
    for (const c of list)
      if (c.favorite && !c.pinned && !c.conductorParentId && !c.incognito) favs.push(c)
  }
  return favs.sort(
    (a, b) =>
      (b.favoriteAt ?? 0) - (a.favoriteAt ?? 0) || (a.title ?? '').localeCompare(b.title ?? '')
  )
}
