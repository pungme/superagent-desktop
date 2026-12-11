/**
 * Pictures the Conductor passes along with a brief or a follow-up (2026-12-02: the person sent
 * Main a screenshot, Main forwarded it with conductor_send_to_session, and the agent's chat showed
 * only "/var/folders/…/superagent-pasted/paste-….png, read it" in the text, with no picture).
 *
 * The tools take an explicit `images` list of absolute paths; older-style briefs that only name a
 * pasted picture's path in the text are found here too. Either way the picture goes to the agent as
 * a real attachment (the same as one the person attaches), and its path leaves the shown text.
 */

/** Where Superagent keeps the pictures a person pastes, drops or sends from the phone. */
const PASTED_DIR = /superagent-(?:pasted|uploads)[\\/]/
const IMAGE_EXT = /\.(?:png|jpe?g|gif|webp)$/i
/** An absolute path to a picture in Superagent's paste folder, as it sits in a message. */
const PASTED_PATH =
  /(?:[A-Za-z]:)?[\\/](?:[^\s"'`()<>[\]]+[\\/])*superagent-(?:pasted|uploads)[\\/][^\s"'`()<>[\]]+?\.(?:png|jpe?g|gif|webp)(?=$|[\s"'`()<>[\],;:!?]|\.(?:\s|$))/gi

export const MAX_ROUTED_IMAGES = 6

/** The pasted pictures a text names, in order, once each. */
export function pastedImagePaths(text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(PASTED_PATH)) if (!out.includes(m[0])) out.push(m[0])
  return out
}

/** Whether a path may be sent as a picture: absolute, an image by its name. */
export function isRoutableImagePath(p: string): boolean {
  // Absolute: /… on a Mac, C:\… (or C:/…) on Windows.
  const absolute = p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p)
  return absolute && IMAGE_EXT.test(p) && !p.includes('\0') && !/(^|[\\/])\.\.([\\/]|$)/.test(p)
}

/** The pictures a routed message carries: the explicit list first, then paths in the text. */
export function routedImages(text: string, explicit: readonly string[] = []): string[] {
  const out: string[] = []
  for (const p of [...explicit.map((s) => s.trim()), ...pastedImagePaths(text)])
    if (p && isRoutableImagePath(p) && !out.includes(p)) out.push(p)
  return out.slice(0, MAX_ROUTED_IMAGES)
}

/**
 * The text with the given pictures' paths taken out, and the words that only pointed at them
 * ("(…png, read it)", "Screenshot: …png") tidied away. Other paths and words stay.
 */
export function withoutImagePaths(text: string, paths: readonly string[]): string {
  let t = text
  for (const p of paths) {
    if (!p) continue
    const esc = p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    // "(<path>, read it)" / "(<path>)" / "[<path>]" -> nothing
    t = t.replace(
      new RegExp(
        `\\s*[([]\\s*${esc}\\s*(?:[,;:–—-]\\s*(?:please\\s+)?(?:read|open|see|look at)\\s+(?:it|this|that)\\b[^)\\]]*)?[)\\]]`,
        'gi'
      ),
      ''
    )
    // "<path>, read it" / "<path> (read it)"
    t = t.replace(
      new RegExp(
        `${esc}\\s*(?:[,;:–—-]\\s*|\\(\\s*)(?:please\\s+)?(?:read|open|see|look at)\\s+(?:it|this|that)\\b\\)?\\.?`,
        'gi'
      ),
      ''
    )
    t = t.split(p).join('')
  }
  return t
    .replace(/[ \t]+([,.;:!?])/g, '$1')
    .replace(/(?:Screenshot|Picture|Image|Attached)\s*:\s*(?=\n|$)/gi, '')
    .replace(/\(\s*\)|\[\s*\]/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Whether a path names one of Superagent's own pasted pictures (the phone's land there too). */
export function isPastedImagePath(p: string): boolean {
  return PASTED_DIR.test(p) && isRoutableImagePath(p)
}

export function imageMediaType(p: string): string {
  const ext = (p.match(IMAGE_EXT)?.[0] ?? '.png').slice(1).toLowerCase()
  return ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : `image/${ext}`
}
