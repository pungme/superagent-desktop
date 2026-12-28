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
