// Computer use inside Superagent's own window (2026-12-16, "skydive feature should be able to
// control everything in superagent as well").
//
// Superagent is an app like any other for the mouse, the keyboard and accessibility, EXCEPT where an
// agent could approve or widen its own powers. Those places are marked in the window itself
// (`data-agent-off` in the renderer, `renderer/src/lib/agent-guard.ts`) and the window reports
// them; this file is the pure part: what a report means for a click, a key, a text and a control.
// Everything fails closed: no report, a malformed one or a slow one is a refusal.

export interface GuardRect {
  x: number
  y: number
  w: number
  h: number
}

/** What the window says about itself when asked (all coordinates are CSS pixels of its viewport). */
export interface GuardReport {
  /** Regions that are never clicked, pressed, filled or focused: permission and ask cards, sign-in approvals, sealed settings. */
  regions: GuardRect[]
  /** Lists of what the person visited or kept: covered in an agent's picture. */
  unseen?: GuardRect[]
  /** A permission, a question or a sign-in waits for the person (or a sealed settings page is open): keys that could answer it are refused. */
  pending: boolean
  /** The keyboard focus is inside a refused region. */
  focusIn: boolean
  /** The focus is in a message box (a textarea or an editable block): the person sends what is written there, never an agent. */
  composer: boolean
  /** The keyboard focus is in a field that takes text (never a password, never inside a refused region). */
  editable: boolean
  /** Epoch ms of the last key pressed in a text field of the window; 0 when none. */
  typedAt: number
  /** The page's zoom (CSS px → points). */
  zoom: number
}

export function parseGuardReport(raw: unknown): GuardReport | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  const rects = (list: unknown): GuardRect[] | null => {
    if (!Array.isArray(list)) return null
    const out: GuardRect[] = []
    for (const g of list.slice(0, 400)) {
      const o = g as Record<string, unknown>
      const x = num(o?.x),
        y = num(o?.y),
        w = num(o?.w),
        h = num(o?.h)
      if (x === null || y === null || w === null || h === null) return null
      out.push({ x, y, w, h })
    }
    return out
  }
  const regions = rects(r.regions)
  const unseen = rects(r.unseen ?? [])
  if (!regions || !unseen) return null
  const zoom = num(r.zoom)
  const typedAt = num(r.typedAt)
  if (zoom === null || zoom <= 0 || typedAt === null) return null
  if (
    typeof r.pending !== 'boolean' ||
    typeof r.focusIn !== 'boolean' ||
    typeof r.editable !== 'boolean' ||
    typeof r.composer !== 'boolean'
  )
    return null
  return { regions, ...(r.unseen === undefined ? {} : { unseen }), pending: r.pending, focusIn: r.focusIn, editable: r.editable, composer: r.composer, typedAt, zoom }
}

export interface ScreenRect {
  x: number
  y: number
  w: number
  h: number
}

/** The refused regions in screen points: the window's content origin plus each rect scaled by the zoom, padded a little. */
export function screenRegions(
  report: GuardReport,
  origin: { x: number; y: number },
  pad = 3
): ScreenRect[] {
  return report.regions
    .filter((g) => g.w > 0 && g.h > 0)
    .map((g) => ({
      x: origin.x + g.x * report.zoom - pad,
      y: origin.y + g.y * report.zoom - pad,
      w: g.w * report.zoom + 2 * pad,
      h: g.h * report.zoom + 2 * pad
    }))
}

export function inRegions(regions: ScreenRect[], x: number, y: number): boolean {
  return regions.some((g) => x >= g.x && x <= g.x + g.w && y >= g.y && y <= g.y + g.h)
}

export function touchesRegions(regions: ScreenRect[], f: ScreenRect): boolean {
  return regions.some((g) => f.x < g.x + g.w && f.x + f.w > g.x && f.y < g.y + g.h && f.y + f.h > g.y)
}

/** Whether a point is inside the window's content (a window's own frame, title bar and edges are not the page). */
export function inContent(b: ScreenRect, x: number, y: number): boolean {
  return x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h
}

export const SELF_REFUSED_POINT =
  "That is a part of Superagent where an agent never clicks: a permission or question card, a sign-in approval, or the Computer use, Logins, Remote control, Accounts and Connections settings. The person answers those. Use another part of Superagent, or tell them what to do there."
export const SELF_REFUSED_KEYS =
  "A permission, a question or a protected settings page is open in Superagent, so keys that could answer it are not pressed. Click the field you mean with the mouse, then type; the person answers the request themselves."
export const SELF_NO_SEND =
  "Superagent's message boxes are sent by the person: an agent may write a draft there, never press Return or Send (a message sent from here would speak as the person to their other agents). Tell them what you wrote."
export const SELF_NO_FIELD =
  "The keyboard is not in a text field of Superagent, so nothing was typed. Click the field you mean first."
export const SELF_PERSON_TYPING =
  "The person is typing in Superagent right now, so nothing was typed or filled. Wait a few seconds and look again."

/** How long after the person's last key their typing counts as in progress. */
export const PERSON_TYPING_MS = 8_000
/** Keys the agent's own action causes are seen by the window up to this long after the action finished. */
export const OWN_KEY_ECHO_MS = 1_500

/** Command-chords that are plain editing and nothing else in Superagent. Any other ⌘ / ⌃ / ⌥ chord is refused there (⌘Q quits, ⌘W closes, ⌘, opens settings, ⌘↩ allows). */
const SAFE_CHORDS = new Set(['cmd+a', 'cmd+c', 'cmd+v', 'cmd+z', 'cmd+shift+z'])

export function normalChord(keys: string): string {
  const parts = keys
    .toLowerCase()
    .split(/[+\-\s]+/)
    .filter(Boolean)
    .map((p) => (p === 'command' || p === 'meta' || p === 'super' ? 'cmd' : p === 'control' ? 'ctrl' : p === 'option' || p === 'opt' ? 'alt' : p))
  const mods = ['cmd', 'ctrl', 'alt', 'shift'].filter((m) => parts.includes(m))
  const rest = parts.filter((p) => !['cmd', 'ctrl', 'alt', 'shift'].includes(p))
  return [...mods, ...rest].join('+')
}

export type SelfKeyAction = { type: 'key'; keys: string } | { type: 'type'; text: string }

export interface SelfKeyContext {
  report: GuardReport
  now: number
  /** When the agent's own last key action finished in this window (0 = never). */
  lastOwnKeyAt: number
  /** The page that has the keyboard is the app's own window (not a web page in a pane, a dialog or a float). */
  appHasKeys: boolean
}

/** Why a key or a text must not be sent to Superagent now, or null. */
export function selfKeysRefusal(a: SelfKeyAction, c: SelfKeyContext): string | null {
  if (!c.appHasKeys) return "The keyboard is not in Superagent's main window (a dialog or another window has it), so nothing was typed."
  const { report: r } = c
  if (r.focusIn) return SELF_REFUSED_KEYS
  if (a.type === 'type') {
    // A tab, an escape or any control character moves focus or acts on what has it: a
    // field, a Tab, then Return would press the button the focus landed on.
    if (r.composer && /[\r\n]/.test(a.text)) return SELF_NO_SEND
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u0009\u000b-\u001f\u007f]/.test(a.text))
      return 'Tabs and control characters are not typed into Superagent; type the text, and use computer_key for Return.'
    if (!r.editable) return SELF_NO_FIELD
  } else {
    const chord = normalChord(a.keys)
    if (r.composer && /(^|\+)(return|enter)$/.test(chord) && !/(^|\+)shift(\+|$)/.test(chord)) return SELF_NO_SEND
    const hasMod = /(^|\+)(cmd|ctrl|alt)(\+|$)/.test(chord)
    if (hasMod && !SAFE_CHORDS.has(chord))
      return `${a.keys} is one of Superagent's own shortcuts (it can quit, close, open settings or answer a request), and computer use does not press it.`
    if (r.pending && (/(^|\+)escape$|(^|\+)esc$/.test(chord) || /(^|\+)[0-9]$/.test(chord)))
      return SELF_REFUSED_KEYS
    // Tab moves focus; whatever has it is checked again before the next key.
  }
  // The person's own typing: a key in a text field that the agent did not cause.
  if (personIsTyping(r, c.now, c.lastOwnKeyAt)) return SELF_PERSON_TYPING
  return null
}

/**
 * The person typed in a field of the window lately, and not as a result of the agent's own keys:
 * `lastOwnKeyEnd` is when the agent's last key action finished; a key the window saw up to
 * OWN_KEY_ECHO_MS after that (or before it) is the agent's.
 */
export function personIsTyping(r: GuardReport, now: number, lastOwnKeyEnd: number): boolean {
  if (!(r.typedAt > 0) || now - r.typedAt >= PERSON_TYPING_MS) return false
  return !(lastOwnKeyEnd > 0 && r.typedAt <= lastOwnKeyEnd + OWN_KEY_ECHO_MS)
}
