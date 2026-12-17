/**
 * "What's new": a short card after an update that shows each new feature once,
 * with a picture, one or two plain lines and, where there is one, a "Try it".
 *
 * Adding the next feature is one entry at the TOP of WHATS_NEW (newest first):
 * a new `id` (never reuse one), a kicker, a title, the lines and the picture
 * (a `scene` name drawn in components/WhatsNew.tsx). It is shown once to people
 * who were already using the app; someone setting it up for the first time gets
 * the tour instead and never sees today's list as "new" (markAllSeen on setup).
 */

export interface WhatsNewEntry {
  /** Stable forever: it is what "seen" remembers. */
  id: string
  kicker: string
  title: string
  /** One or two plain lines. */
  text: string
  /** Which drawing the card shows (components/WhatsNew.tsx SCENES). */
  scene: string
  /** A "Try it" the card can do in place. */
  action?: 'try-dot'
  /** Only for beta builds (a feature still behind the beta). */
  betaOnly?: boolean
}

export const WHATS_NEW: WhatsNewEntry[] = [
  {
    id: 'dot-2026-12',
    kicker: 'Menu bar',
    title: 'Superagent Control: in your menu bar.',
    text: 'Superagent Control lives in your Mac’s menu bar. Click its icon to ask something or hand off a job. Press and hold to talk, let go to send.',
    scene: 'dot',
    action: 'try-dot',
    betaOnly: true
  }
]

export const WHATS_NEW_SEEN_KEY = 'cove.whatsNewSeen'

type KV = Pick<Storage, 'getItem' | 'setItem'>

/** The ids already shown (or dismissed). Bad or missing storage reads as none. */
export function readSeen(raw: string | null): string[] {
  if (!raw) return []
  try {
    const v = JSON.parse(raw)
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

/** What the card should show, newest first: not seen yet, and not beta-only on a stable build. */
export function unseenEntries(
  entries: WhatsNewEntry[],
  seen: string[],
  isBeta: boolean
): WhatsNewEntry[] {
  const done = new Set(seen)
  return entries.filter((e) => !done.has(e.id) && (!e.betaOnly || isBeta))
}

/** A version string from a beta build ("2.1.7-beta.2"). */
export function isBetaVersion(version: string | null | undefined): boolean {
  return /-beta\b/i.test(version ?? '')
}

export function markSeen(ids: string[], storage: KV): void {
  const seen = new Set(readSeen(storage.getItem(WHATS_NEW_SEEN_KEY)))
  ids.forEach((id) => seen.add(id))
  storage.setItem(WHATS_NEW_SEEN_KEY, JSON.stringify([...seen]))
}

/** Setting up for the first time: everything there is today is not "new" to them. */
export function markAllSeen(storage: KV): void {
  markSeen(
    WHATS_NEW.map((e) => e.id),
    storage
  )
}

export const CARD_MAX = 292
const CARD_MIN = 200
const EDGE = 12

/**
 * Where the card goes: inside the sidebar's width (the person may have dragged it narrow), and
 * if it would still reach over a message box (sidebar folded away, a very narrow sidebar) it
 * rises above that box instead of covering it.
 */
export function placeCard(
  sidebarRight: number,
  boxes: { left: number; top: number; right: number }[],
  viewH: number
): { width: number; bottom: number } {
  const width = Math.max(CARD_MIN, Math.min(CARD_MAX, sidebarRight - EDGE * 2))
  const right = EDGE + width
  const under = boxes.filter((b) => b.left < right && b.right > EDGE && b.top > viewH / 2)
  const top = under.length ? Math.min(...under.map((b) => b.top)) : viewH
  return { width, bottom: Math.max(EDGE, viewH - top + EDGE) }
}
