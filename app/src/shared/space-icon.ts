/**
 * The icon a workspace (Space) wears in the sidebar picker, with no setup. Pure: the rule, no Electron.
 *
 *  1. Default gets a neutral glyph.
 *  2. If most of the workspace's projects share one project picture, that picture.
 *  3. Else the first project that has a picture.
 *  4. Else letters on a colour taken from the name (the same name always gets the same colour).
 */
import { BADGE_COLORS } from './project-look'

export type SpaceIcon =
  | { kind: 'image'; dataUri: string }
  | { kind: 'letters'; text: string; color: string }
  | { kind: 'neutral' }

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
 * `pictures` are the projects' own pictures (a custom one, a favicon or an app icon; null when a
 * project only has a plain glyph), in the order the sidebar lists the projects.
 */
export function pickSpaceIcon(
  space: { id: string; name: string },
  pictures: (string | null)[],
  override?: string | null
): SpaceIcon {
  if (override) return { kind: 'image', dataUri: override }
  if (space.id === 'default') return { kind: 'neutral' }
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
  return { kind: 'letters', text: spaceLetters(space.name), color: spaceColor(space.name) }
}
