import { randomUUID } from 'crypto'

/**
 * "Allow for 1 hour" on a key's card (2026-12-31): the command of one conversation, for the script an agent
 * is still working on. For exactly the words, folder, keys and way of giving them on the card (`wideHash`),
 * in that conversation only, whatever its code has become.
 *
 * In memory and nowhere else: a quit ends it. Nothing here makes it longer, a use least of all. No tool
 * gives, lengthens or lists it; it is given and ended in the app's own window (keys.ts).
 */
export const HOUR_MS = 60 * 60_000

interface Hour {
  id: string
  chatId: string
  workspaceId: string
  /** The keys it hands over, by id. One of them replaced or deleted ends it. */
  keys: string[]
  mark: string
  label: string
  /** By the clock on the wall, which goes on while the Mac sleeps, and by one nobody can set. */
  from: number
  until: number
  ends: number
}

export interface HourView {
  id: string
  chatId: string
  label: string
  until: number
}

const hours = new Map<string, Hour>()
let changed: () => void = () => undefined
/** Told when one ends by itself or with its conversation: Settings lists them. */
export function onHoursChanged(fn: () => void): void {
  changed = fn
}

const over = (h: Hour): boolean => {
  const wall = Date.now()
  // Set back to before it was given: the wall clock says nothing any more.
  return wall >= h.until || wall < h.from || performance.now() >= h.ends
}

function drop(which: (h: Hour) => boolean): boolean {
  let gone = false
  for (const h of [...hours.values()]) if (which(h)) gone = hours.delete(h.id) || gone
  if (gone) changed()
  return gone
}

type Use = Pick<Hour, 'chatId' | 'keys' | 'mark'>
const same = (h: Hour, u: Use): boolean =>
  h.chatId === u.chatId && h.mark === u.mark && JSON.stringify(h.keys) === JSON.stringify(u.keys)

/** Its hour that runs: how much of it is left, in ms, or 0. Looked at before every command. */
export function hourLeft(u: Use): number {
  drop(over)
  const h = [...hours.values()].find((x) => same(x, u))
  return h ? Math.max(0, Math.min(h.until - Date.now(), h.ends - performance.now())) : 0
}

/** The person pressed it. One that still runs is not made longer. */
export function giveHour(u: Use & Pick<Hour, 'workspaceId' | 'label'>): void {
  if (hourLeft(u)) return
  const from = Date.now()
  const h: Hour = {
    id: randomUUID(),
    chatId: u.chatId,
    workspaceId: u.workspaceId,
    keys: [...u.keys],
    mark: u.mark,
    label: u.label,
    from,
    until: from + HOUR_MS,
    ends: performance.now() + HOUR_MS
  }
  hours.set(h.id, h)
  // For the list only: each use looks at the clocks itself.
  setTimeout(() => drop(over), HOUR_MS + 50).unref?.()
  changed()
}

export function endHour(id: string): boolean {
  return drop((h) => h.id === id)
}
/** Closed, archived or deleted, or its project was. */
export function endHoursOf(chatOrWorkspace: string): void {
  drop((h) => h.chatId === chatOrWorkspace || h.workspaceId === chatOrWorkspace)
}
export function endHoursOfKey(keyId: string): void {
  drop((h) => h.keys.includes(keyId))
}

export function hoursOfKey(keyId: string): HourView[] {
  return [...hours.values()]
    .filter((h) => !over(h) && h.keys.includes(keyId))
    .map(({ id, chatId, label, until }) => ({ id, chatId, label, until }))
}
