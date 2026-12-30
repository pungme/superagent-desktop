/**
 * A window and the phone can both write one conversation. The window holds a copy in
 * memory and saves it against the revision it read; when the Mac stored something the
 * window had not seen (the phone drove the chat), the save was refused with "Transcript
 * changed in another window" and saving stopped until the conversation was reopened.
 *
 * What the Mac adds is only ever new items at the end, so the two can be put together:
 * the stored items (the window's own version of any it also holds, since it may have
 * edited them), then whatever only the window has (its streaming reply, a message it just sent).
 */
export interface Keyed {
  kind: string
  [k: string]: unknown
}

/** A stable identity for a transcript item, or null when it has none. */
export function itemKey(item: Keyed): string | null {
  const inner = item[item.kind] as { id?: unknown } | undefined
  const id = inner && typeof inner === 'object' && 'id' in inner ? inner.id : item.id
  return typeof id === 'string' && id ? `${item.kind}:${id}` : null
}

export function itemKeys<T extends Keyed>(items: readonly T[]): Set<string> {
  const out = new Set<string>()
  for (const it of items) {
    const k = itemKey(it)
    if (k) out.add(k)
  }
  return out
}

/**
 * `local` is the window's copy (its own edits and deletions are the truth for what it
 * held); `stored` is what the Mac has now; `base` is the keys of what the window last
 * read or saved. What the other writer added is whatever `stored` has that the window
 * neither held nor already has, and it goes on the end. Items the window removed stay
 * removed, and a conversation emptied elsewhere is not brought back.
 */
export function mergeTranscripts<T extends Keyed>(
  stored: readonly T[],
  local: readonly T[],
  base: ReadonlySet<string>
): T[] {
  const mine = itemKeys(local)
  if (stored.length === 0 && base.size > 0) {
    // Cleared by someone else: keep only what the window made since.
    return local.filter((it) => {
      const k = itemKey(it)
      return !k || !base.has(k)
    })
  }
  const added = stored.filter((it) => {
    const k = itemKey(it)
    return !!k && !base.has(k) && !mine.has(k)
  })
  return [...local, ...added]
}

/**
 * mergeTranscripts when it is known which items are the other writer's (a tail that joined on): only
 * those are looked up, not the thousands before them.
 */
export function withAdded<T extends Keyed>(added: readonly T[], local: readonly T[]): T[] {
  const fresh = new Map<string, T>()
  for (const it of added) {
    const k = itemKey(it)
    if (k && !fresh.has(k)) fresh.set(k, it)
  }
  for (let i = local.length - 1; i >= 0 && fresh.size; i--) {
    const k = itemKey(local[i])
    if (k) fresh.delete(k)
  }
  return fresh.size ? [...local, ...fresh.values()] : (local as T[])
}

/**
 * The writer's new baseline after a merge: `stored` (what the Mac holds now), but where the same item
 * (same key, same place) was already in the window's last saved baseline, that earlier object. The
 * writer compares by identity, so a baseline of freshly parsed objects made every item look changed:
 * each line main appended to an open chat (a notice, a Conductor line) re-saved its whole transcript
 * (8,900 items, 15.8 MB, every second on the person's Conductor Main; 2026-12-16). The Mac only ever
 * adds items at the end, so an item already saved at that place holds what the window saved.
 */
export function alignBaseline<T extends Keyed>(prev: readonly T[], stored: readonly T[]): T[] {
  const out = new Array<T>(stored.length)
  for (let i = 0; i < stored.length; i++) {
    const p = prev[i]
    if (p === stored[i]) {
      out[i] = p
      continue
    }
    const k = p ? itemKey(p) : null
    out[i] = p && k && k === itemKey(stored[i]) ? p : stored[i]
  }
  return out
}

/**
 * What the Mac holds, rebuilt from the window's saved copy and a tail read from one item before its
 * end: `prev` up to there, then the tail. Null when the tail does not join on (cleared, replaced,
 * shorter, or a different item at the seam): read the whole transcript instead.
 */
export function storedFromTail<T extends Keyed>(prev: readonly T[], tail: readonly T[], from: number, length: number): T[] | null {
  if (from < 0 || from !== prev.length - 1 || length < prev.length || tail.length !== length - from) return null
  const seam = itemKey(prev[from])
  if (!seam || seam !== itemKey(tail[0])) return null
  return [...prev.slice(0, from), ...tail]
}
