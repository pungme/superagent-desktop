/**
 * The pictures a Conductor send carries, read from disk (shared/routed-images.ts has the rules).
 * No Electron here: unit-tested on real temp files.
 */
import { readFile, stat } from 'node:fs/promises'
import { imageMediaType, routedImages, withoutImagePaths } from '../shared/routed-images'

/** Under the card composer's limit (cardImages: ~11.5 MB of base64). */
const MAX_BYTES = 8 * 1024 * 1024

export interface RoutedLoad {
  /** What the agent's chat shows: the text without the attached pictures' paths. */
  text: string
  images: { mediaType: string; data: string }[]
  /** The paths that were attached. */
  paths: string[]
  /** Named but not attached (gone, too big, unreadable). */
  missing: string[]
}

export async function loadRouted(
  text: string,
  explicit: readonly string[] = []
): Promise<RoutedLoad> {
  const images: RoutedLoad['images'] = []
  const paths: string[] = []
  const missing: string[] = []
  for (const p of routedImages(text, explicit)) {
    try {
      const s = await stat(p)
      if (!s.isFile() || s.size === 0 || s.size > MAX_BYTES) {
        missing.push(p)
        continue
      }
      images.push({ mediaType: imageMediaType(p), data: (await readFile(p)).toString('base64') })
      paths.push(p)
    } catch {
      missing.push(p)
    }
  }
  if (!paths.length) return { text, images, paths, missing }
  const shown = withoutImagePaths(text, paths)
  return { text: shown || 'See the picture.', images, paths, missing }
}
