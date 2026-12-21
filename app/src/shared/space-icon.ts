/**
 * The icon a workspace (Space) wears in the sidebar picker, with no setup. Pure: the rule, no Electron.
 *
 *  1. Default wears the Superagent app icon.
 *  2. If most of the workspace's projects share one project picture, that picture.
 *  3. Else the first project that has a picture.
 *  4. Else letters on a colour taken from the name (the same name always gets the same colour).
 */
import { BADGE_COLORS } from './project-look'
import { SUPERAGENT_MARK } from './superagent-mark'

export type SpaceIcon =
  | { kind: 'image'; dataUri: string }
  | { kind: 'letters'; text: string; color: string }
  /** Default from older Macs: a plain grey circle; `text` its letters (absent: a glyph then). Default
   *  is the app icon (an image) now; phones still draw this for a Mac that sends it. */
  | { kind: 'neutral'; text?: string }

/** Colours that read well behind white letters; not gray/black, which look like "off". */
const PALETTE = ['red', 'orange', 'green', 'teal', 'blue', 'indigo', 'purple', 'pink'] as const

/** A small stable hash (FNV-1a). */
function hash(s: string): number {
  let h = 0x811c9dc5
  for (const ch of s) {
    h ^= ch.codePointAt(0) ?? 0
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h
}

export function spaceColor(name: string): string {
  return BADGE_COLORS[PALETTE[hash(name.trim().toLowerCase()) % PALETTE.length]]
}

/** One or two letters: "WePush" → "W", "Side Hustle" → "SH", "" → "?". */
export function spaceLetters(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean)
  const first = (w: string): string => [...w.replace(/^[^\p{L}\p{N}]+/u, '')][0] ?? ''
  const out = words.length > 1 ? first(words[0]) + first(words[1]) : first(words[0] ?? '')
  return (out || '?').toUpperCase()
}

/**
 * Letters for every workspace, no two alike, so circles in a row never read the same: "WePush" and
 * "Work" are "We" and "Wo" (not both "W"); a third clash gets a number. Default wears the app icon,
 * not letters, so it takes no part.
 */
export function distinctLetters(spaces: { id: string; name: string }[]): Map<string, string> {
  const out = new Map<string, string>()
  const lettered = spaces.filter((s) => s.id !== 'default')
  const base = new Map(lettered.map((s) => [s.id, spaceLetters(s.name)]))
  const taken = new Set<string>()
  const clash = (id: string): boolean =>
    lettered.some((o) => o.id !== id && base.get(o.id) === base.get(id))
  for (const s of lettered) if (!clash(s.id)) taken.add(base.get(s.id)!)
  for (const s of lettered) {
    let text = base.get(s.id)!
    if (clash(s.id)) {
      const chars = [...s.name.trim().replace(/[^\p{L}\p{N}]/gu, '')]
      const two = chars.length > 1 ? chars[0].toUpperCase() + chars[1].toLowerCase() : text
      text = two
      for (let n = 2; taken.has(text); n++) text = `${chars[0]?.toUpperCase() ?? '?'}${n}`
    }
    taken.add(text)
    out.set(s.id, text)
  }
  return out
}

/**
 * `pictures` are the projects' own pictures (a custom one, a favicon or an app icon; null when a
 * project only has a plain glyph), in the order the sidebar lists the projects.
 */
export function pickSpaceIcon(
  space: { id: string; name: string },
  pictures: (string | null)[],
  override?: string | null,
  letters?: string
): SpaceIcon {
  if (override) return { kind: 'image', dataUri: override }
  if (space.id === 'default') return { kind: 'image', dataUri: SUPERAGENT_MARK }
  const counts = new Map<string, number>()
  for (const p of pictures) if (p) counts.set(p, (counts.get(p) ?? 0) + 1)
  let top: string | null = null
  let topN = 0
  for (const [p, n] of counts) {
    if (n > topN) {
      top = p
      topN = n
    }
  }
  // "Most" = more than half of the projects that have a picture at all (a project with only the
  // plain folder glyph says nothing); a tie goes to whichever came first.
  const pictured = pictures.filter(Boolean).length
  if (top && topN * 2 > pictured) return { kind: 'image', dataUri: top }
  const first = pictures.find((p): p is string => Boolean(p))
  if (first) return { kind: 'image', dataUri: first }
  return {
    kind: 'letters',
    text: letters ?? spaceLetters(space.name),
    color: spaceColor(space.name)
  }
}
