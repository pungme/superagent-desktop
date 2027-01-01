import { nativeImage } from 'electron'
import { readFile, stat as statOf } from 'fs/promises'
import { extname } from 'path'
import {
  KEPT_WIDTH,
  freshKeptShownImage,
  keepShownImage,
  keepShownImageAside,
  keptShownImage,
  scaledAside
} from './shown-images'
import { PICTURE_MAX_BYTES } from './picture-size'
import { ThumbCache } from './thumb-cache'

/**
 * The pictures the window shows from files on this Mac, scaled.
 *
 * Decoding, scaling and encoding happen in a process of their own (shown-images.ts). In the main
 * process one Retina screenshot took 80 to 330 ms, twice over when a copy was kept as well: opening
 * an agent whose replies held a few of them stopped every window for more than a second (2026-12-25).
 * nativeImage is what is left where that cannot be done (not a Mac, a file sips refuses).
 */

export type Thumbnail = { mediaType: string; data: string } | { missing: true } | null

const thumbs = new ThumbCache()
/** The tiny ones apart, so rows of icons never push a chat's pictures out. */
const tinies = new ThumbCache(12 * 1024 * 1024)
/** The same picture asked for by two places at once is made once. */
const making = new Map<string, Promise<Thumbnail>>()

/** What nativeImage reads; sips reads more, but those were never shown and still are not. */
const isPngOrJpeg = (path: string): boolean =>
  ['.png', '.jpg', '.jpeg'].includes(extname(path).toLowerCase())

const jpeg = (bytes: Buffer): { mediaType: string; data: string } => ({
  mediaType: 'image/jpeg',
  data: bytes.toString('base64')
})

/** The picture at `path`, at most `max` wide; `missing` when neither it nor a kept copy exists. */
export async function pictureThumbnail(path: string, max: number): Promise<Thumbnail> {
  const stat = await statOf(path).catch(() => null)
  // A picture the agent made is small; anything huge is not worth decoding to show at 900px.
  if (stat && stat.size > PICTURE_MAX_BYTES) return null
  // Gone (often /tmp, emptied on restart): show the copy kept when it was shown.
  const kept = stat ? null : keptShownImage(path)
  // Neither the file nor a copy: say so, so the chat can tell the person
  // the picture is gone instead of showing a chip that looks like a link.
  if (!stat && !kept) return { missing: true }
  // The same file at the same width gives the same picture: made once (thumb-cache.ts).
  const key = ThumbCache.key(path, stat?.mtimeMs ?? 'kept', stat?.size ?? 0, max)
  const cached = thumbs.get(key)
  if (cached) return cached
  const running = making.get(key)
  if (running) return running
  const job = make(path, stat?.mtimeMs ?? null, kept, max)
    .catch(() => null)
    .then((out) => {
      if (out && 'data' in out) thumbs.set(key, out)
      return out
    })
    .finally(() => making.delete(key))
  making.set(key, job)
  return job
}

async function make(
  path: string,
  mtimeMs: number | null,
  kept: string | null,
  max: number
): Promise<Thumbnail> {
  const quality = max > 900 ? 82 : 72
  if (kept || isPngOrJpeg(path)) {
    // The copy at KEPT_WIDTH first: it outlives the file, and scaling down from it is far less work.
    if (mtimeMs !== null) await keepShownImageAside(path, mtimeMs, true)
    const small = kept ?? (mtimeMs !== null ? freshKeptShownImage(path, mtimeMs) : null)
    // At that width (or, with the file gone, above it) the copy is the answer as it is.
    if (small && (max === KEPT_WIDTH || (kept && max > KEPT_WIDTH)))
      return jpeg(await readFile(small))
    const from = small && max < KEPT_WIDTH ? small : (kept ?? path)
    const made = await scaledAside(from, { width: max, quality })
    if (made) return jpeg(made)
  }
  // The old way, on the main thread.
  const img = nativeImage.createFromPath(kept ?? path)
  if (img.isEmpty()) return null
  const { width } = img.getSize()
  if (mtimeMs !== null)
    keepShownImage(path, mtimeMs, () =>
      (width > KEPT_WIDTH ? img.resize({ width: KEPT_WIDTH }) : img).toJPEG(82)
    )
  return jpeg((width > max ? img.resize({ width: max }) : img).toJPEG(quality))
}

/**
 * A small square-ish preview of an image file as a data URL (PNG, transparency kept). The desk's
 * icons and the Files panel's rows ask again on every redraw, so a file as it is now is made once.
 */
export async function tinyThumbnail(path: string): Promise<string | null> {
  try {
    const { size, mtimeMs } = await statOf(path)
    if (size > 40 * 1024 * 1024) return null
    const side = 128
    const key = ThumbCache.key(path, mtimeMs, size, side)
    const cached = tinies.get(key)
    if (cached) return cached.data
    const url = await makeTiny(path, side)
    if (url) tinies.set(key, { mediaType: 'image/png', data: url })
    return url
  } catch {
    return null
  }
}

async function makeTiny(path: string, side: number): Promise<string | null> {
  const made = isPngOrJpeg(path) ? await scaledAside(path, { box: side }) : null
  if (made) return `data:image/png;base64,${made.toString('base64')}`
  const img = nativeImage.createFromPath(path)
  if (img.isEmpty()) return null
  const { width, height } = img.getSize()
  return (width >= height ? img.resize({ width: side }) : img.resize({ height: side })).toDataURL()
}
