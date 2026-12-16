/**
 * The chat a project shows when the one you were in is gone (closed, moved to another workspace,
 * never opened here): its Conductor's Main when it has one, else the newest conversation of the
 * project itself. Never a Conductor's worker agent, never one that was closed from the Conductor, and never "the first in the list" (the
 * oldest, or whatever sorts first): those read as a random session. Only a project with nothing
 * else falls back to its newest chat of any kind.
 */
export interface PickableChat {
  id: string
  conductorParentId?: string | null
  conductorClosedAt?: number | null
  archivedAt?: number | null
}

export function defaultChat(list: readonly PickableChat[]): string | null {
  // The Main is the chat the workers report to.
  for (const c of list) {
    const main = c.conductorParentId
    if (main && list.some((x) => x.id === main)) return main
  }
  for (let i = list.length - 1; i >= 0; i--) {
    const c = list[i]
    if (!c.conductorParentId && !c.conductorClosedAt && c.archivedAt == null) return c.id
  }
  // Everything here is archived or a Conductor's: the newest that is not archived, else nothing
  // new to start on but the newest of all (a project whose chats are all archived still opens).
  for (let i = list.length - 1; i >= 0; i--) if (list[i].archivedAt == null) return list[i].id
  return list.length ? list[list.length - 1].id : null
}
