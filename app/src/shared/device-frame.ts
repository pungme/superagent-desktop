/**
 * The shape of an Apple device around its simulator's screen, for drawing a frame (DeviceFrame.tsx) and
 * for cutting the live screen to it (native/simview.m). Points, the device upright: its screen's corner
 * radii, how much body there is on each side, where the Dynamic Island, notch or Home button sits.
 * The numbers are measurements of the hardware; the drawing is our own.
 *
 * A device this file does not know gets a plain frame with next to no rounding: never another device's.
 */

/** Which way the device is held. 'left': turned a quarter clockwise, its top on the right. */
export type Turn = 'portrait' | 'left' | 'right'
/** Top left, top right, bottom right, bottom left. */
export type Corners = [number, number, number, number]
export interface Sides {
  t: number
  r: number
  b: number
  l: number
}

export interface DeviceShape {
  kind: 'island' | 'notch' | 'home' | 'pad' | 'duo-folded' | 'duo-open' | 'plain'
  /** The screen. */
  w: number
  h: number
  corners: Corners
  /** Body beyond the screen, metal edge included. */
  body: Sides
  bodyCorners: Corners
  /** What covers part of the screen: the island, or the notch hanging from the top edge. */
  cut?: { x: number; y: number; w: number; h: number }
  /** Radius of the Home button in the bottom body. */
  home?: number
  /** Buttons on the edges, measured from the body's top (l, r) or left (t). */
  buttons: { side: 'l' | 'r' | 't'; at: number; len: number }[]
}

interface Spec {
  kind: DeviceShape['kind']
  /** Screen width; the height follows the picture, `h` only until there is one. */
  w: number
  h: number
  r: number | Corners
  body: number | Sides
  bodyR?: number | Corners
  cut?: 'island' | [w: number, h: number]
  home?: number
  buttons?: DeviceShape['buttons']
}

const PHONE_BUTTONS: DeviceShape['buttons'] = [
  { side: 'l', at: 160, len: 32 },
  { side: 'l', at: 221, len: 62 },
  { side: 'l', at: 300, len: 62 },
  { side: 'r', at: 245, len: 100 }
]
const PAD_BUTTONS: DeviceShape['buttons'] = [
  { side: 'r', at: 100, len: 50 },
  { side: 'r', at: 163, len: 50 }
]
const island = (w: number, h: number, r: number): Spec => ({
  kind: 'island',
  w,
  h,
  r,
  body: 18,
  cut: 'island',
  buttons: PHONE_BUTTONS
})
const notch = (w: number, h: number, r: number, cut: [number, number], body = 22): Spec => ({
  kind: 'notch',
  w,
  h,
  r,
  body,
  cut,
  buttons: PHONE_BUTTONS
})
const homePhone = (w: number, h: number): Spec => ({
  kind: 'home',
  w,
  h,
  r: 0,
  body: { t: 105, r: 24, b: 105, l: 24 },
  bodyR: 58,
  home: 31,
  buttons: PHONE_BUTTONS.map((b) => ({ ...b, at: b.at - 40 }))
})
const homePad = (w: number, h: number): Spec => ({
  kind: 'home',
  w,
  h,
  r: 0,
  body: { t: 83, r: 47, b: 83, l: 47 },
  bodyR: 48,
  home: 26,
  buttons: PAD_BUTTONS
})
const pad = (w: number, h: number, r: number, body: number): Spec => ({
  kind: 'pad',
  w,
  h,
  r,
  body,
  buttons: PAD_BUTTONS
})

/** First match wins. Names as normalised by `modelWords`: "iphone 17 pro max". */
const MODELS: [RegExp, Spec][] = [
  [/^iphone air/, island(420, 912, 62)],
  [/^iphone 1[678] pro max/, island(440, 956, 62)],
  [/^iphone (1[678] pro|17$)/, island(402, 874, 62)],
  [/^iphone (14 pro max|15 (plus|pro max)|16 plus)/, island(430, 932, 55)],
  [/^iphone (14 pro|15( pro)?$|16$)/, island(393, 852, 55)],
  [/^iphone (13 pro max|14 plus)/, notch(428, 926, 53, [162, 34])],
  [/^iphone (13( pro)?$|14$|16e|17e)/, notch(390, 844, 47, [162, 34])],
  [/^iphone 13 mini/, notch(375, 812, 44, [174, 38])],
  [/^iphone 12 pro max/, notch(428, 926, 53, [208, 32])],
  [/^iphone 12( pro)?$/, notch(390, 844, 47, [208, 32])],
  [/^iphone 12 mini/, notch(375, 812, 44, [226, 34])],
  [/^iphone (11 pro|xs) max/, notch(414, 896, 39, [209, 30], 29)],
  [/^iphone (11 pro$|xs$|x$)/, notch(375, 812, 39, [209, 30], 29)],
  [/^iphone (11|xr)$/, notch(414, 896, 41.5, [230, 33], 29)],
  [/^iphone (se( 1st generation)?|5s?)$|^ipod/, homePhone(320, 568)],
  [/^iphone [678]s? plus/, homePhone(414, 736)],
  [/^iphone (se|[678]s?$)/, homePhone(375, 667)],
  [/^ipad mini a20/, pad(756, 1158, 47, 45)],
  [/^ipad mini (a17|6th)/, pad(744, 1133, 21.5, 60)],
  [/^ipad pro 13 inch/, pad(1032, 1376, 30, 46)],
  [/^ipad pro 11 inch m/, pad(834, 1210, 30, 46)],
  [/^ipad pro 11 inch/, pad(834, 1194, 18, 46)],
  [/^ipad pro 12 9 inch [3-6]/, pad(1024, 1366, 18, 46)],
  [/^ipad air 13/, pad(1024, 1366, 18, 59)],
  [/^ipad air (11|[45]th)/, pad(820, 1180, 18, 59)],
  [/^ipad (10th|a16)/, pad(820, 1180, 25, 59)],
  [/^ipad pro (9 7|10 5|12 9) inch/, homePad(834, 1112)],
  [/^ipad (air (2|3rd)|mini (4|5th)|[5-9]th)/, homePad(810, 1080)]
]

const DUO_FOLDED: Spec = {
  kind: 'duo-folded',
  w: 466,
  h: 678,
  // The hinge side is square: only the free edge is rounded.
  r: [5, 59, 59, 5],
  body: { t: 14, r: 14, b: 14, l: 26 },
  bodyR: [10, 73, 73, 10],
  buttons: [
    { side: 't', at: 236, len: 62 },
    { side: 't', at: 316, len: 62 },
    { side: 'r', at: 202, len: 80 }
  ]
}
/** Its screen reports itself upright, though it is held on its side: the fold runs across. */
const DUO_OPEN: Spec = { kind: 'duo-open', w: 669, h: 951, r: 57, body: 14 }

/** A device type's id ("com.apple…SimDeviceType.iPhone-17-Pro") or a name, as plain words. */
export function modelWords(s: string): string {
  return s
    .replace(/^.*SimDeviceType\./, '')
    .replace(/ʀ/g, 'r')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/(\d+)gb\b/, '')
    .trim()
}

function specOf(model: string, long: number): Spec {
  const m = modelWords(model)
  if (/^iphone duo/.test(m))
    // The two screens differ only a little in shape: 1.455 folded, 1.422 open.
    return !long || long > 1.438 ? DUO_FOLDED : DUO_OPEN
  const hit = MODELS.find(([re]) => re.test(m))
  if (hit) return hit[1]
  if (/^ipad/.test(m)) return { kind: 'plain', w: 820, h: 1180, r: 8, body: 46 }
  // An iPhone newer than this file: rounded as all of them are, and nothing drawn over its screen.
  if (/^iphone/.test(m) && (!long || long > 1.95))
    return { kind: 'plain', w: 402, h: 874, r: 40, body: 18 }
  return { kind: 'plain', w: 400, h: 400 * (long || 1.5), r: 0, body: 14, bodyR: 10 }
}

const all = (n: number | Corners): Corners => (typeof n === 'number' ? [n, n, n, n] : n)

/**
 * The device around a picture of `w` × `h` (any unit, either way up; 0 when there is none yet).
 * `model`: the device type's id, or the simulator's name when that is all there is.
 * `native`: w × h is the device's own framebuffer, which stays upright when it turns, so a wide one
 * belongs to a device that is wide to begin with (a TV).
 */
export function deviceShape(model: string, w: number, h: number, native = false): DeviceShape {
  const long = w > 0 && h > 0 ? Math.max(w, h) / Math.min(w, h) : 0
  const s = specOf(model, long)
  const body = typeof s.body === 'number' ? { t: s.body, r: s.body, b: s.body, l: s.body } : s.body
  const corners = all(s.r)
  const wide = native && w > h && s.kind === 'plain'
  const cut =
    s.cut === 'island'
      ? { x: (s.w - 125) / 2, y: s.r === 62 ? 14 : 11, w: 125, h: 37 }
      : s.cut && { x: (s.w - s.cut[0]) / 2, y: 0, w: s.cut[0], h: s.cut[1] }
  return {
    kind: s.kind,
    w: wide ? s.w * long : s.w,
    // The picture's own proportions, so the frame meets it on every side.
    h: wide ? s.w : long ? s.w * long : s.h,
    corners,
    body,
    bodyCorners: all(
      s.bodyR ?? (corners.map((r) => r + (typeof s.body === 'number' ? s.body : 0)) as Corners)
    ),
    ...(cut ? { cut } : {}),
    ...(s.home ? { home: s.home } : {}),
    buttons: s.buttons ?? []
  }
}

/** Does it matter which way a device on its side was turned? */
export function hasTop(s: DeviceShape): boolean {
  return !!s.cut || !!s.home || s.kind === 'duo-folded'
}

/** The whole device, as held. */
export function outerSize(s: DeviceShape, turn: Turn): { w: number; h: number } {
  const w = s.w + s.body.l + s.body.r
  const h = s.h + s.body.t + s.body.b
  return turn === 'portrait' ? { w, h } : { w: h, h: w }
}

/** The screen inside `outerSize`, as held. */
export function screenRect(
  s: DeviceShape,
  turn: Turn
): { x: number; y: number; w: number; h: number } {
  const { t, r, b, l } = s.body
  if (turn === 'left') return { x: b, y: l, w: s.h, h: s.w }
  if (turn === 'right') return { x: t, y: r, w: s.h, h: s.w }
  return { x: l, y: t, w: s.w, h: s.h }
}

/** The screen's corners as CSS, in shares of a box of the screen's shape, so they hold at any size. */
export function cornersCss(s: DeviceShape, turn: Turn): string {
  const [tl, tr, br, bl] = s.corners
  const c =
    turn === 'left' ? [bl, tl, tr, br] : turn === 'right' ? [tr, br, bl, tl] : [tl, tr, br, bl]
  const { w, h } = screenRect(s, turn)
  const pct = (of: number): string => c.map((r) => `${((r / of) * 100).toFixed(2)}%`).join(' ')
  return `${pct(w)} / ${pct(h)}`
}

/**
 * How the live screen is cut, in shares of its upright width: macOS draws it above the page, so what
 * covers the screen has to be drawn there too. [radius, hinge side square?, x, y, w, h of the cut].
 */
export type ScreenCut = [number, 0 | 1, number, number, number, number]
export function screenCut(s: DeviceShape): ScreenCut {
  const c = s.cut ?? { x: 0, y: 0, w: 0, h: 0 }
  return [
    Math.max(...s.corners) / s.w,
    s.kind === 'duo-folded' ? 1 : 0,
    c.x / s.w,
    c.y / s.w,
    c.w / s.w,
    c.h / s.w
  ]
}
