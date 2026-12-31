/**
 * What a reply's picture looked like the last time it was drawn (2026-12-30, "why does the scrolling
 * so bad"). The transcript keeps only the rows near the view, so a reply with pictures is mounted
 * again every time it comes near. Each time its pictures began as 120x80 boxes and were read from
 * disk again: the row went 1496 → 1025 → 1496 px, and the text under the pointer jumped by the
 * difference. A picture seen before now has its size, and mostly its bytes, on the first frame.
 */
export type PictureSize = { w: number; h: number }

/** Letters of base64, not the memory a decoded picture takes: 640 px ones are ~100 KB each, so the last
 *  couple of hundred. */
export const MAX_BYTES = 24_000_000
const MAX_SIZES = 4000

const bytes = new Map<string, string>()
let held = 0
const sizes = new Map<string, PictureSize>()

export const pictureKey = (src: string, base?: string): string => `${base ?? ''}\n${src}`

export const keptPicture = (key: string): string | undefined => bytes.get(key)
export const keptSize = (key: string): PictureSize | undefined => sizes.get(key)

/** Newest last; the oldest bytes go first, their sizes stay (they cost nothing). */
export function keepPicture(key: string, src: string, size: PictureSize | null): void {
  failed.delete(key)
  held -= bytes.get(key)?.length ?? 0
  bytes.delete(key)
  // One larger than all of it is not kept, its size is.
  if (src.length <= MAX_BYTES) {
    bytes.set(key, src)
    held += src.length
  }
  while (held > MAX_BYTES) {
    const [old, data] = bytes.entries().next().value!
    bytes.delete(old)
    held -= data.length
  }
  if (!size) return
  sizes.delete(key)
  sizes.set(key, size)
  if (sizes.size > MAX_SIZES) sizes.delete(sizes.keys().next().value!)
}

/** Its size read from the file ahead of the picture itself, as it will be drawn: at most `max` wide. */
export function expectSize(key: string, size: PictureSize, max: number): void {
  if (sizes.has(key)) return
  sizes.set(key, size.w > max ? { w: max, h: Math.max(1, Math.round((size.h * max) / size.w)) } : size)
  if (sizes.size > MAX_SIZES) sizes.delete(sizes.keys().next().value!)
}

/** Pictures that could not be shown: true = the file is gone, false = it could not be read. */
const failed = new Map<string, boolean>()
export const keptGone = (key: string): boolean | undefined => failed.get(key)

export function forgetPicture(key: string, gone: boolean): void {
  held -= bytes.get(key)?.length ?? 0
  bytes.delete(key)
  sizes.delete(key)
  failed.delete(key)
  failed.set(key, gone)
  if (failed.size > MAX_SIZES) failed.delete(failed.keys().next().value!)
}

/** The picture's own size, before it is put on the page. Null when it cannot be decoded. */
export async function sizeOfPicture(src: string): Promise<PictureSize | null> {
  try {
    const im = new Image()
    im.src = src
    await im.decode()
    return im.naturalWidth && im.naturalHeight ? { w: im.naturalWidth, h: im.naturalHeight } : null
  } catch {
    return null
  }
}

/** Rows whose picture above the top of the view is about to take its real size, and since when. */
const settling = new WeakMap<Element, { at: number; above: boolean }>()

/** Call just before a loading picture is replaced: the row grows here, above what is being read, or not. */
export function noteSettling(el: Element | null): void {
  const row = el?.closest('.easy-vrow')
  const view = row?.closest('.easy-scroll')
  if (!el || !row || !view) return
  const above = el.getBoundingClientRect().bottom <= view.getBoundingClientRect().top
  const old = settling.get(row)
  const now = performance.now()
  settling.set(row, { at: now, above: above && (!old || now - old.at > 250 || old.above) })
}

/** Whether this row's change of height just now happened above the view (once per change). */
export function settledAbove(row: Element | undefined): boolean {
  const s = row && settling.get(row)
  if (!row || !s) return false
  settling.delete(row)
  return s.above && performance.now() - s.at < 250
}
