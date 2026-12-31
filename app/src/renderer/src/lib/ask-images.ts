/** Helpers for the pictures inside a question (components/AskImages.tsx). */

const WEB = /^(https?|data|blob):/i

/** A picture's bytes as something an <img> can show (main reads files; a web address loads as is). */
export async function askImageUrl(
  src: string,
  width: number,
  base?: string
): Promise<string | null> {
  if (WEB.test(src)) return src
  try {
    const r = await window.cove.fileThumbnail(src, { base, width })
    return r && 'data' in r ? `data:${r.mediaType};base64,${r.data}` : null
  } catch {
    return null
  }
}

/** Whether a picture's file is gone, without reading it. */
export async function askImageGone(src: string, base?: string): Promise<boolean> {
  if (WEB.test(src)) return false
  const r = await window.cove.fileLook(src, base).catch(() => null)
  return !!r && 'missing' in r
}

/** Pictures of questions whose file was gone when last looked for. A question is mounted again each time it
 *  comes near the view: drawn with their room first and dropped a moment later, the text below leapt. */
const goneAsks = new Set<string>()
const MAX_GONE = 1000
const askKey = (src: string, base?: string): string => `${base ?? ''}\n${src}`
export const askWasGone = (src: string, base?: string): boolean => goneAsks.has(askKey(src, base))
export function noteAskGone(src: string, base: string | undefined, gone: boolean): void {
  const key = askKey(src, base)
  goneAsks.delete(key)
  if (!gone) return
  goneAsks.add(key)
  // The one noted longest ago goes: it is looked for again when its question comes near.
  if (goneAsks.size > MAX_GONE) goneAsks.delete(goneAsks.values().next().value!)
}

/** How many tiles a wide row shows: all of up to 4, else 3 and a "+N more" tile. */
export function askTilePlan(n: number, max = 4): { shown: number; more: number } {
  if (n <= max) return { shown: n, more: 0 }
  return { shown: max - 1, more: n - (max - 1) }
}
