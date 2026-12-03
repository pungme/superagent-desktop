/**
 * A project's accent colour, read off its own icon (Settings › Statistics tints each project's bar
 * with it). The colour the icon is mostly made of, by hue, weighted by how colourful and opaque each
 * pixel is; greys, near-white and near-black do not count. An icon with no real colour (a black
 * logo, a white glyph) has no accent: the caller keeps its default bar.
 *
 * Only the hue and a capped saturation are returned: the lightness is the theme's (CSS), so a dark
 * navy logo and a pale yellow one both give a bar that reads on light and on dark.
 */
export interface Accent {
  h: number
  s: number
}

const BUCKETS = 36

/** RGBA bytes (row by row) → the icon's accent, or null when it has no real colour. */
export function accentFromRGBA(px: ArrayLike<number>): Accent | null {
  const weight = new Array<number>(BUCKETS).fill(0)
  const sx = new Array<number>(BUCKETS).fill(0)
  const sy = new Array<number>(BUCKETS).fill(0)
  const sat = new Array<number>(BUCKETS).fill(0)
  let total = 0
  let colourful = 0
  for (let i = 0; i + 3 < px.length; i += 4) {
    const a = px[i + 3] / 255
    if (a < 0.5) continue
    const r = px[i] / 255
    const g = px[i + 1] / 255
    const b = px[i + 2] / 255
    const max = Math.max(r, g, b)
    const min = Math.min(r, g, b)
    const l = (max + min) / 2
    total += a
    const d = max - min
    if (d < 0.12 || l < 0.1 || l > 0.94) continue
    const s = d / (1 - Math.abs(2 * l - 1))
    if (s < 0.25) continue
    let h: number
    if (max === r) h = ((g - b) / d) % 6
    else if (max === g) h = (b - r) / d + 2
    else h = (r - g) / d + 4
    h = (h * 60 + 360) % 360
    const w = a * s * d
    const k = Math.floor(h / (360 / BUCKETS)) % BUCKETS
    weight[k] += w
    sat[k] += s * w
    sx[k] += Math.cos((h * Math.PI) / 180) * w
    sy[k] += Math.sin((h * Math.PI) / 180) * w
    colourful += a
  }
  // Under ~6% of the visible icon in colour: a monochrome logo with a speck, no accent.
  if (total === 0 || colourful / total < 0.06) return null
  // The strongest hue with its neighbours, so a gradient's middle wins over one edge of it.
  let best = -1
  let bestW = 0
  for (let k = 0; k < BUCKETS; k++) {
    const w = weight[(k + BUCKETS - 1) % BUCKETS] + weight[k] + weight[(k + 1) % BUCKETS]
    if (w > bestW) {
      bestW = w
      best = k
    }
  }
  if (best < 0) return null
  let x = 0
  let y = 0
  let ws = 0
  let ss = 0
  for (const k of [(best + BUCKETS - 1) % BUCKETS, best, (best + 1) % BUCKETS]) {
    x += sx[k]
    y += sy[k]
    ws += weight[k]
    ss += sat[k]
  }
  const h = Math.round(((Math.atan2(y, x) * 180) / Math.PI + 360) % 360)
  // Calm, Apple-like: never neon, never washed out.
  const s = Math.round(Math.min(72, Math.max(42, (ss / ws) * 100 * 0.8)))
  return { h, s }
}

const SAMPLE = 32
const known = new Map<string, Accent | null>()
const pending = new Map<string, Promise<Accent | null>>()

/** The accent already read for this picture (undefined: not read yet). */
export function knownAccent(src: string): Accent | null | undefined {
  return known.get(src)
}

/** Reads the picture once (cached by its data URI / URL); null when it has none or cannot load. */
export function readAccent(src: string): Promise<Accent | null> {
  if (known.has(src)) return Promise.resolve(known.get(src) ?? null)
  const running = pending.get(src)
  if (running) return running
  const p = new Promise<Accent | null>((resolve) => {
    const img = new Image()
    img.onload = () => {
      try {
        const c = document.createElement('canvas')
        c.width = SAMPLE
        c.height = SAMPLE
        const ctx = c.getContext('2d', { willReadFrequently: true })
        if (!ctx) return resolve(null)
        ctx.drawImage(img, 0, 0, SAMPLE, SAMPLE)
        resolve(accentFromRGBA(ctx.getImageData(0, 0, SAMPLE, SAMPLE).data))
      } catch {
        resolve(null)
      }
    }
    img.onerror = () => resolve(null)
    img.src = src
  }).then((a) => {
    known.set(src, a)
    pending.delete(src)
    return a
  })
  pending.set(src, p)
  return p
}
