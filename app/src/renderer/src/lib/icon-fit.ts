/**
 * How a project's own picture fills a square tile, so every tile reads the same size whatever the
 * picture is (components/ProjectIcon.tsx ProjectTile):
 * - `bleed`: it fills its square already (an iOS icon, a favicon on a solid square, an SVG with its
 *   own rounded corners). Shown edge to edge, clipped by the tile's radius.
 * - `padded`: a macOS app icon, a solid squircle inside Apple's transparent margin (supercut's).
 *   Shown scaled up so the squircle IS the tile; `box` is the squircle within the picture, as
 *   fractions of its width and height.
 * - `glyph`: a shape on transparency (a logo, a mascot). Shown contained, inset, on the tile's
 *   neutral fill.
 */
export type IconFit =
  | { kind: 'bleed' }
  | { kind: 'padded'; box: { l: number; t: number; w: number; h: number } }
  | { kind: 'glyph' }

const SOLID = 40

/**
 * Reads an n×n alpha sample of the picture (row by row, 0-255). `aspect` is the picture's own
 * width / height, so a squircle drawn into a stretched sample is still known as square.
 */
export function fitFromAlpha(alpha: ArrayLike<number>, n: number, aspect = 1): IconFit {
  const at = (x: number, y: number): boolean => alpha[y * n + x] > SOLID
  let l = n
  let t = n
  let r = -1
  let b = -1
  let solid = 0
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++)
      if (at(x, y)) {
        solid++
        if (x < l) l = x
        if (x > r) r = x
        if (y < t) t = y
        if (y > b) b = y
      }
  if (r < 0) return { kind: 'glyph' }
  const corners = [at(1, 1), at(n - 2, 1), at(1, n - 2), at(n - 2, n - 2)].filter(Boolean).length
  if (corners >= 3) return { kind: 'bleed' }
  const margin = Math.max(l, t, n - 1 - r, n - 1 - b) / n
  const bw = (r - l + 1) / n
  const bh = (b - t + 1) / n
  const fill = solid / ((r - l + 1) * (b - t + 1))
  // Solid to (almost) every edge, only the corners cut: its own rounded square. A shape that only
  // touches the edges (a mascot drawn to its box) is not: it stays a glyph.
  if (margin <= 0.04 && fill >= 0.85) return { kind: 'bleed' }
  // The box in units of the picture's shorter side, so a wide picture is judged in real pixels.
  const sw = aspect >= 1 ? bw * aspect : bw
  const sh = aspect >= 1 ? bh : bh / aspect
  const square = Math.abs(sw - sh) / Math.max(sw, sh) <= 0.08
  if (square && Math.min(sw, sh) >= 0.55 && fill >= 0.85)
    return { kind: 'padded', box: { l: l / n, t: t / n, w: bw, h: bh } }
  return { kind: 'glyph' }
}

const SAMPLE = 48
const known = new Map<string, IconFit>()
const pending = new Map<string, Promise<IconFit>>()

/** The fit of a picture already measured, if any (no work). */
export function knownFit(src: string): IconFit | undefined {
  return known.get(src)
}

/** Measures a picture once per source (data URIs: never tainted). A failure reads as `bleed`. */
export function measureFit(src: string): Promise<IconFit> {
  const done = known.get(src)
  if (done) return Promise.resolve(done)
  const running = pending.get(src)
  if (running) return running
  const p = new Promise<IconFit>((resolve) => {
    const img = new Image()
    img.onload = () => {
      let fit: IconFit = { kind: 'bleed' }
      try {
        const c = document.createElement('canvas')
        c.width = SAMPLE
        c.height = SAMPLE
        const ctx = c.getContext('2d', { willReadFrequently: true })
        if (ctx) {
          ctx.drawImage(img, 0, 0, SAMPLE, SAMPLE)
          const px = ctx.getImageData(0, 0, SAMPLE, SAMPLE).data
          const a = new Uint8ClampedArray(SAMPLE * SAMPLE)
          for (let i = 0; i < a.length; i++) a[i] = px[i * 4 + 3]
          const w = img.naturalWidth || 1
          const h = img.naturalHeight || 1
          fit = fitFromAlpha(a, SAMPLE, w / h)
        }
      } catch {
        // A picture the canvas cannot read: show it as it is.
      }
      known.set(src, fit)
      pending.delete(src)
      resolve(fit)
    }
    img.onerror = () => {
      const fit: IconFit = { kind: 'bleed' }
      known.set(src, fit)
      pending.delete(src)
      resolve(fit)
    }
    img.src = src
  })
  pending.set(src, p)
  return p
}
