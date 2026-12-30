import type { WireChat } from '../../shared/companion-protocol'

/**
 * The chat list a phone holds, so the next one can go as only what changed.
 *
 * The whole list (500 chats, ~200 KB) went out on every agent state change in
 * any chat, to every phone. A phone that says it understands `chatsDelta` is
 * sent just the chats whose content changed — when the list has the same chats
 * in the same order, which is almost always (a turn ending changes `live`,
 * `updatedAt` and the preview of one chat). Any other change (a chat created,
 * removed, moved) goes as the whole list, as before.
 */
export interface ChatsBase {
  ids: string[]
  json: Map<string, string>
}

export type ChatsPlan = { kind: 'skip' } | { kind: 'full' } | { kind: 'delta'; changed: WireChat[] }

export function baseOf(chats: WireChat[], stringify: (v: unknown) => string): ChatsBase {
  return { ids: chats.map((c) => c.id), json: new Map(chats.map((c) => [c.id, stringify(c)])) }
}

export function planChats(
  base: ChatsBase | null,
  chats: WireChat[],
  stringify: (v: unknown) => string,
  deltaOk: boolean,
  touched = false
): { plan: ChatsPlan; next: ChatsBase } {
  const next = baseOf(chats, stringify)
  if (!base) return { plan: { kind: 'full' }, next }
  const sameOrder =
    base.ids.length === next.ids.length && base.ids.every((id, i) => id === next.ids[i])
  if (!sameOrder) return { plan: { kind: 'full' }, next }
  const changed = chats.filter((c) => base.json.get(c.id) !== next.json.get(c.id))
  // Something the phone reads after a chat list changed too (the splits): it is told, with nothing to patch.
  if (changed.length === 0 && touched)
    return { plan: deltaOk ? { kind: 'delta', changed } : { kind: 'full' }, next }
  if (changed.length === 0) return { plan: { kind: 'skip' }, next }
  // Half the list changed: the whole list is no bigger than a pile of patches.
  if (!deltaOk || changed.length * 2 > chats.length) return { plan: { kind: 'full' }, next }
  return { plan: { kind: 'delta', changed }, next }
}

/**
 * The first list must be there before the phone hangs up: iPhone 1.0.16 waits 12 s for the whole
 * welcome and then dials again. On 2026-12-29 it was 470 KB, 16 s of a 30 KB/s upload, every time.
 * Above this many characters (sealed) a welcome goes without the chats' last words, which follow.
 */
export const WELCOME_MAX = 60_000
/** Those follow in pieces of about this size, so an answer to a tap is never behind much. */
const REST_CHARS = 40_000

/**
 * The chats as a phone needs them. It hides a closed agent's chat wherever it shows chats, and on
 * 2026-12-29 those were 475 of 683: one it does not hold yet is not sent. One it holds stays in, so
 * closing an agent goes as that one change. And a mark that is off is left out: the phone reads a
 * missing one the same. `cwd`, `live` and `provider` always go: it tells a missing `cwd` from ''.
 */
export function forPhone(chats: WireChat[], holds: ChatsBase | null): WireChat[] {
  return chats
    .filter((c) => !(c.conductor === 'session' && c.closed) || holds?.json.has(c.id))
    .map((c) => {
      const lean = { ...c }
      for (const k of ['pinned', 'pending', 'favorite'] as const) if (!lean[k]) delete lean[k]
      for (const k of ['pinnedAt', 'favoriteAt', 'loop', 'preview'] as const)
        if (lean[k] == null) delete lean[k]
      return lean
    })
}

/** What a welcome left out, newest chats first, to go as `chatsDelta`s behind it. */
export function restOf(chats: WireChat[]): WireChat[][] {
  const pieces: WireChat[][] = []
  let size = Infinity
  for (const c of chats.filter((c) => c.preview).sort((a, b) => b.updatedAt - a.updatedAt)) {
    const own = JSON.stringify(c).length
    if (size + own > REST_CHARS) {
      pieces.push([])
      size = 0
    }
    pieces[pieces.length - 1].push(c)
    size += own
  }
  return pieces
}
