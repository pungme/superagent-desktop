/**
 * A project's look: the name the sidebar, headers, the Conductor's card and the phone show, and its
 * icon. Both are the person's own display only: the folder on disk keeps its name, git is never
 * touched. The person changes them by hand (the project's right-click / ⋯ menu → Name and Icon…,
 * the Conductor's header menu) and any agent through `app_rename_project` / `app_set_project_icon`;
 * both go through main's `changeProjectLook` (main/project-look.ts), which keeps the previous look
 * for a one-step undo.
 *
 * Pure: the rules and the words. No Electron, no store.
 */

/** Longest name kept; a sidebar row shows far less. */
export const NAME_MAX = 80

/** The folder's own name, which the project goes back to on Reset. */
export function folderName(path: string): string {
  const parts = path.replace(/[\\/]+$/, '').split(/[\\/]/)
  return parts[parts.length - 1] || path
}

/** A name the app will store, or null: trimmed, one line, no control characters, not empty. */
export function cleanName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const n = raw
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!n) return null
  return [...n].slice(0, NAME_MAX).join('').trim()
}

/** A badge drawn from words: an emoji, or one to three letters, on a colour. */
export interface BadgeSpec {
  kind: 'emoji' | 'letters'
  text: string
  /** A colour name from BADGE_COLORS or a #rrggbb hex. */
  color: string
}

/** The swatches the sheet offers, and the names an agent may use. */
export const BADGE_COLORS: Record<string, string> = {
  red: '#e5484d',
  orange: '#f76b15',
  yellow: '#f5b70a',
  green: '#30a46c',
  teal: '#12a594',
  blue: '#0090ff',
  indigo: '#3e63dd',
  purple: '#8e4ec6',
  pink: '#d6409f',
  brown: '#a18072',
  gray: '#6f6e77',
  black: '#1c1c1f'
}

/** The colour as #rrggbb, or null when it is neither a known name nor a hex. */
export function badgeHex(color: unknown): string | null {
  if (typeof color !== 'string') return null
  const c = color.trim().toLowerCase()
  if (BADGE_COLORS[c]) return BADGE_COLORS[c]
  if (c === 'grey') return BADGE_COLORS.gray
  const m = c.match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/)
  if (!m) return null
  const h = m[1].length === 3 ? [...m[1]].map((x) => x + x).join('') : m[1]
  return `#${h}`
}

/** One grapheme-ish emoji (with its modifiers and joiners), or null. */
export function cleanEmoji(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const t = raw.trim()
  if (!t || [...t].length > 12) return null
  if (!/\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(t)) return null
  if (/[\p{L}\p{N}]/u.test(t.replace(/[\u{1F1E6}-\u{1F1FF}]/gu, '').replace(/[0-9#*]\uFE0F?\u20E3/gu, ''))) return null
  return t
}

/** One to three letters or digits for a monogram, upper-cased; null otherwise. */
export function cleanLetters(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const t = raw.replace(/\s+/g, '')
  if (!t || [...t].length > 3 || !/^[\p{L}\p{N}&+.-]+$/u.test(t)) return null
  return t.toUpperCase()
}

/** A badge the app will draw, or why not (words for the agent or the sheet). */
export function checkBadge(spec: Partial<BadgeSpec>): { ok: true; badge: BadgeSpec } | { ok: false; why: string } {
  const color = badgeHex(spec.color ?? 'blue')
  if (!color)
    return { ok: false, why: `"${spec.color}" is not a colour I know. Use one of ${Object.keys(BADGE_COLORS).join(', ')}, or a #hex.` }
  if (spec.kind === 'emoji') {
    const e = cleanEmoji(spec.text)
    return e ? { ok: true, badge: { kind: 'emoji', text: e, color } } : { ok: false, why: 'That is not a single emoji.' }
  }
  const l = cleanLetters(spec.text)
  return l ? { ok: true, badge: { kind: 'letters', text: l, color } } : { ok: false, why: 'Letters must be 1 to 3 letters or digits.' }
}

/** The badge's two gradient stops: a lighter top-left, a deeper bottom-right of the same colour. */
export function badgeStops(hex: string): [string, string] {
  const n = parseInt(hex.slice(1), 16)
  const rgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255]
  const mix = (to: number, t: number): string =>
    '#' + rgb.map((v) => Math.round(v + (to - v) * t).toString(16).padStart(2, '0')).join('')
  return [mix(255, 0.18), mix(0, 0.22)]
}

/**
 * Draws a badge as a square PNG data URI. Self-contained on purpose (no imports, no closures): the
 * window calls it directly, and main runs its source in a window (`toString()`) when an agent asks
 * for an emoji or letters, since main has no canvas.
 */
export function drawBadgePng(spec: { kind: string; text: string; top: string; bottom: string }, size = 256): string {
  const c = document.createElement('canvas')
  c.width = size
  c.height = size
  const g = c.getContext('2d')
  if (!g) return ''
  const grad = g.createLinearGradient(0, 0, size, size)
  grad.addColorStop(0, spec.top)
  grad.addColorStop(1, spec.bottom)
  g.fillStyle = grad
  g.fillRect(0, 0, size, size)
  const shine = g.createLinearGradient(0, 0, 0, size * 0.6)
  shine.addColorStop(0, 'rgba(255,255,255,0.24)')
  shine.addColorStop(1, 'rgba(255,255,255,0)')
  g.fillStyle = shine
  g.fillRect(0, 0, size, size * 0.6)
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  const letters = spec.kind === 'letters'
  const count = Array.from(spec.text).length
  const scale = letters ? (count >= 3 ? 0.36 : count === 2 ? 0.46 : 0.56) : 0.58
  g.font = letters
    ? `700 ${size * scale}px -apple-system, "SF Pro Rounded", system-ui, sans-serif`
    : `${size * scale}px "Apple Color Emoji", "Segoe UI Emoji", sans-serif`
  g.shadowColor = letters ? 'rgba(0,0,0,0.25)' : 'rgba(0,0,0,0.28)'
  g.shadowBlur = size * (letters ? 0.04 : 0.05)
  if (!letters) g.shadowOffsetY = size * 0.02
  g.fillStyle = '#fff'
  g.fillText(spec.text, size / 2, size * (letters ? 0.53 : 0.55))
  return c.toDataURL('image/png')
}

/** What `drawBadgePng` takes for a checked badge. */
export function badgeDrawArgs(b: BadgeSpec): { kind: string; text: string; top: string; bottom: string } {
  const [top, bottom] = badgeStops(badgeHex(b.color) ?? BADGE_COLORS.blue)
  return { kind: b.kind, text: b.text, top, bottom }
}

/** A look, as kept for undo. `icon` null = the icon found in the folder (no override). */
export interface Look {
  name: string
  icon: string | null
}

/** The receipt line for a change, in plain words; null when nothing changed. */
export function lookLine(before: Look, after: Look, folder: string, undo = false): string | null {
  const renamed = before.name !== after.name
  const iconChanged = before.icon !== after.icon
  if (!renamed && !iconChanged) return null
  if (undo) {
    if (renamed && iconChanged) return `Undid the last change: ${after.name} has its previous name and icon again`
    if (renamed) return `Undid the last change: ${before.name} is ${after.name} again`
    return `Undid the last change: ${after.name} has its previous icon again`
  }
  const nameBit = renamed
    ? after.name === folder
      ? `Put ${before.name} back to its folder name, ${after.name}`
      : `Renamed ${before.name} to ${after.name}`
    : ''
  const iconBit = iconChanged
    ? after.icon === null
      ? 'its icon back to the one in its folder'
      : 'a new icon'
    : ''
  if (renamed && iconChanged) return `${nameBit}, with ${iconBit}`
  if (renamed) return nameBit
  return after.icon === null ? `Put ${after.name}'s icon back to the one in its folder` : `Gave ${after.name} a new icon`
}
