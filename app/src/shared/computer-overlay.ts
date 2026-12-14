/**
 * The overlay layer of computer use: shapes drawn on the screen for the person
 * (a circle, a box, an arrow, a note), and the cursor speed. Pure: no Electron,
 * nothing drawn here. The drawing is native/ring.m (`ring --shape …`).
 */

export type OverlayKind = 'circle' | 'box' | 'arrow' | 'text'

export const OVERLAY_KINDS: OverlayKind[] = ['circle', 'box', 'arrow', 'text']

export type CursorSpeed = 'slow' | 'normal' | 'fast'
export const CURSOR_SPEEDS: CursorSpeed[] = ['slow', 'normal', 'fast']

export function parseSpeed(v: unknown): CursorSpeed {
  return v === 'slow' || v === 'fast' ? v : 'normal'
}

/** How the waits of a pointer move and of the ring's lead are stretched (cuse.c uses the same numbers). */
export const SPEED_FACTOR: Record<CursorSpeed, number> = { slow: 6, normal: 1, fast: 0.15 }

export const OVERLAY_COLORS = {
  blue: '4f8cff',
  green: '34c759',
  orange: 'ff8a3d',
  pink: 'ff4f9a'
} as const
export type OverlayColor = keyof typeof OVERLAY_COLORS

export function parseColor(v: unknown): OverlayColor {
  return typeof v === 'string' && v in OVERLAY_COLORS ? (v as OverlayColor) : 'blue'
}

export const OVERLAY_MIN_MS = 500
export const OVERLAY_MAX_MS = 15_000
export const OVERLAY_DEFAULT_MS = 4_000
/** Shapes up at once: more would cover the screen. */
export const OVERLAY_MAX_SHAPES = 6
export const OVERLAY_TEXT_MAX = 160

export interface OverlaySpec {
  kind: OverlayKind
  /** Desktop points: the centre (circle, text), the top left (box), the tail (arrow). */
  x: number
  y: number
  /** Box: size. Circle: radius as w. Arrow: head at x2, y2. */
  w?: number
  h?: number
  x2?: number
  y2?: number
  text: string
  ms: number
  color: OverlayColor
}

export function clampMs(ms: number | undefined): number {
  const n = Number.isFinite(ms) ? Math.round(ms as number) : OVERLAY_DEFAULT_MS
  return Math.min(OVERLAY_MAX_MS, Math.max(OVERLAY_MIN_MS, n))
}

/** Text as it may be drawn: one line, no control characters, cut. */
export function cleanOverlayText(t: string | undefined): string {
  const hidden = (c: number): boolean =>
    c < 32 ||
    c === 127 ||
    (c >= 0x200b && c <= 0x200f) ||
    (c >= 0x202a && c <= 0x202e) ||
    (c >= 0x2066 && c <= 0x2069)
  const s = [...(t ?? '')]
    .map((ch) => (hidden(ch.codePointAt(0) ?? 0) ? ' ' : ch))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
  return s.length > OVERLAY_TEXT_MAX ? s.slice(0, OVERLAY_TEXT_MAX - 1) + '…' : s
}

/** The arguments of `ring --shape`, or an error for the agent. */
export function overlayArgs(s: OverlaySpec): string[] | string {
  const base = [
    '--shape',
    s.kind,
    String(clampMs(s.ms)),
    OVERLAY_COLORS[s.color],
    cleanOverlayText(s.text)
  ]
  const r = (n: number | undefined): string => String(Math.round(n as number))
  switch (s.kind) {
    case 'circle':
      return [...base, r(s.x), r(s.y), r(s.w && s.w > 4 ? Math.min(s.w, 400) : 40)]
    case 'box':
      if (!(s.w && s.h && s.w >= 4 && s.h >= 4)) return 'A box needs a width and a height.'
      return [...base, r(s.x), r(s.y), r(Math.min(s.w, 4000)), r(Math.min(s.h, 4000))]
    case 'arrow':
      if (s.x2 === undefined || s.y2 === undefined)
        return 'An arrow needs where it points: toX and toY.'
      return [...base, r(s.x), r(s.y), r(s.x2), r(s.y2)]
    case 'text':
      if (!cleanOverlayText(s.text)) return 'A note needs text.'
      return [...base, r(s.x), r(s.y)]
  }
}
