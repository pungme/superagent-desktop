export const WEB = /^(https?|data|blob):/i

/** A picture's bytes as something an <img> can show, through the same route chat images use. */
export async function loadThumb(src: string, width: number): Promise<string | null> {
  if (WEB.test(src)) return src
  try {
    const r = await window.cove.fileThumbnail(src, { width })
    return r && 'data' in r ? `data:${r.mediaType};base64,${r.data}` : null
  } catch {
    return null
  }
}
