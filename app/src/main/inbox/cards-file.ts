import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { isEdited, isOpen, type Card } from '../../shared/inbox'
import { DAY, joined } from '../../shared/inbox-read'
import { EMPTY, KEPT_DAYS, type Kept } from './engine'

export interface Seal {
  seal: (text: string) => Buffer
  open: (bytes: Buffer) => string | null
}
/**
 * The one file the cards are kept in, sealed. One that cannot be opened (cut off, another key, no key right now) is
 * said (`lost`) and never written over. It is tried again at every look (`back`): a key that was only gone for a moment
 * brings its cards back. Only one that still does not open is moved aside, beside the new one, for 45 days.
 */
export function cardsFile(path: string, cipher: () => Seal | null, now: () => number = Date.now): { load: () => Kept; keep: (k: Kept) => void; back: (k: Kept) => Kept | null } {
  let closed = false
  let swept = 0
  const opened = (): Kept | null => {
    try {
      const k = JSON.parse(cipher()?.open(readFileSync(path)) ?? 'null') as Kept | null
      return Array.isArray(k?.cards) ? { ...structuredClone(EMPTY), ...k } : null
    } catch {
      return null // Not what was written: the same as not opened.
    }
  }
  /** Once a day, by the time in the name, which only `keep` gives: no other file is touched. */
  const sweep = (): void => {
    if (now() - swept < DAY) return
    swept = now()
    try {
      const mine = `${basename(path)}.not-opened-`
      for (const f of readdirSync(dirname(path))) {
        const at = f.startsWith(mine) ? /^(\d{13})-*$/.exec(f.slice(mine.length)) : null
        if (at && Number(at[1]) < now() - KEPT_DAYS * DAY) unlinkSync(join(dirname(path), f))
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') console.error('[inbox] an old card file could not be deleted', e)
    }
  }
  return {
    load: () => {
      sweep()
      if (!existsSync(path)) return structuredClone(EMPTY)
      const k = opened()
      if (k) return k
      closed = true
      console.error('[inbox] the card file could not be opened')
      return { ...structuredClone(EMPTY), lost: now() }
    },
    back: (k) => {
      sweep()
      const before = closed ? opened() : null
      if (!before) return null
      closed = false
      return together(before, k)
    },
    keep: (k) => {
      try {
        // No key on this Mac to seal them with: they last until Superagent quits, and are never written in the open.
        const c = cipher()
        // It opens again: `back` puts the two together first, and then they are saved.
        if (!c || (closed && opened())) return
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
        writeFileSync(`${path}.tmp`, c.seal(JSON.stringify(k)), { mode: 0o600 })
        if (closed) {
          let aside = `${path}.not-opened-${now()}`
          while (existsSync(aside)) aside += '-'
          renameSync(path, aside)
          closed = false
        }
        renameSync(`${path}.tmp`, path)
      } catch (e) {
        console.error('[inbox] could not be saved', e)
      }
    }
  }
}

const union = <T extends { id: string }>(first: T[], then: T[]): T[] => [...first, ...then.filter((x) => !first.some((y) => y.id === x.id))]
const under = (c: Card): Card[] => (c.also ?? []).map((a) => a.card)
/**
 * What was kept before and what came since, while the file could not be opened. The same mail may be in both: what was
 * sent or put away wins, then what the person changed since, then what was there before.
 */
function together(before: Kept, since: Kept): Kept {
  const touched = <T extends Pick<Card, 'id' | 'state' | 'draft' | 'wrote'>>(now: T[], old: T[]): T[] =>
    now.filter((c) => !isOpen(c) || (isEdited(c) && !old.some((o) => o.id === c.id && !isOpen(o))))
  const mine = touched(since.cards, before.cards)
  const taken = new Set(mine.flatMap((c) => [c, ...under(c)]).map((c) => c.id))
  const old = before.cards.flatMap((c) => {
    const free = (c.also ?? []).filter((a) => !taken.has(a.card.id))
    return taken.has(c.id) ? free.map((a) => a.card) : [c.also ? { ...c, also: free } : c]
  })
  for (const c of old.flatMap((c) => [c, ...under(c)])) taken.add(c.id)
  const fresh = since.cards.filter((c) => !mine.includes(c)).flatMap((c) => [{ ...c, also: undefined }, ...under(c)]).filter((c) => !taken.has(c.id))
  // Reading goes on where it would have before, or the days between would be missed.
  const next = before.done && (before.done.left ? before.done.since : before.done.at - 60 * 60_000)
  const { lost: _seen, ...rest } = since
  return {
    ...before,
    ...rest,
    cards: joined([...mine, ...old, ...fresh]),
    unanswered: union(union(touched(since.unanswered, before.unanswered), before.unanswered), since.unanswered),
    quiet: union(before.quiet, since.quiet).sort((a, b) => a.at - b.at),
    known: { ...before.known, ...since.known },
    habits: [...before.habits, ...since.habits].slice(-12),
    style: { ...before.style, ...since.style },
    projects: since.projects.length ? since.projects : before.projects,
    names: [...new Set([...before.names, ...since.names])],
    ...(since.done && next ? { from: Math.min(next, before.from ?? next), done: { ...since.done, left: Math.max(since.done.left, before.done!.left) } } : {})
  }
}
