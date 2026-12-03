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

/** How many tiles a wide row shows: all of up to 4, else 3 and a "+N more" tile. */
export function askTilePlan(n: number, max = 4): { shown: number; more: number } {
  if (n <= max) return { shown: n, more: 0 }
  return { shown: max - 1, more: n - (max - 1) }
}
