import { markdownImages } from './chat-images'

/**
 * Pictures an agent sent or made, found in its text: markdown images (a path or a web address) and
 * bare local paths to png / jpg / webp / gif (a saved screenshot, a pasted-image file). Code is
 * left out. Newest-first callers pass texts in that order; the result keeps first-seen order and
 * has no duplicates.
 */
const BARE =
  /(?:^|[\s("'<`])((?:file:\/\/)?(?:~\/|\/)[^\s"'()<>`\]]*[^\s"'()<>`\]]\.(?:png|jpe?g|webp|gif))(?=$|[\s)"'>`.,;:!?\]])/gi
const NOT_CODE = /```[\s\S]*?(?:```|$)/g

export function imagesInText(text: string): string[] {
  if (!text) return []
  const seen = new Set<string>()
  const out: string[] = []
  const add = (src: string): void => {
    const s = src.trim()
    if (s && !seen.has(s)) {
      seen.add(s)
      out.push(s)
    }
  }
  for (const im of markdownImages(text)) {
    if (/^data:/i.test(im.src)) continue
    if (/^(https?:|file:|~\/|\/)/i.test(im.src) || /\.(png|jpe?g|webp|gif)(\?|$)/i.test(im.src))
      add(im.src)
  }
  const prose = text.replace(NOT_CODE, ' ').replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
  for (let m = BARE.exec(prose); m; m = BARE.exec(prose)) add(m[1])
  BARE.lastIndex = 0
  return out
}

/** Pictures across several texts (newest first), capped. */
export function imagesInTexts(texts: string[], max = 12): string[] {
  const seen = new Set<string>()
  for (const t of texts) {
    for (const s of imagesInText(t)) {
      seen.add(s)
      if (seen.size >= max) return [...seen]
    }
  }
  return [...seen]
}

/**
 * A summary as one plain line: image syntax and bare picture paths are dropped (not turned into
 * their alt text). With nothing else left it says what was sent: "sent 2 screenshots".
 */
export function summaryLine(md: string, count = 0): string {
  const without = md
    .replace(/!\[[^\]]*\]\(\s*(?:<[^>]*>|[^)]*)\)?/g, ' ')
    .replace(/!\[[^\]\n]*$/, ' ')
    .replace(BARE_GLOBAL, (m, p: string) => m.replace(p, ' '))
  const plain = plainOf(without)
  if (plain) return plain
  const n = count || imagesInText(md).length
  return n ? `sent ${n} ${n === 1 ? 'screenshot' : 'screenshots'}` : ''
}

const BARE_GLOBAL = new RegExp(BARE.source, 'gi')

function plainOf(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/(\*\*|__|~~)/g, '')
    .replace(/[*_`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** A picture an agent showed with its question: where it is and what it called it ("Before"). */
export interface AskImage {
  src: string
  alt?: string
  /** The option it shows, by its place in the question (`withOptions`). Without: it stands above them all. */
  option?: number
  /** Its size in pixels, where it is known: a tall one gets a taller preview, before it is loaded. */
  w?: number
  h?: number
}

/**
 * The pictures that go with an agent's question, from ONE message that holds its ask block
 * (2026-12-01: "the picture is unrelated. it should be related if it ask something"): the markdown
 * images of that message in the order written, with their alt text, then picture paths the ask
 * block itself names (in its question, options or hints). Never the agent's other or older
 * pictures, never a path merely mentioned in its prose. Code, data: addresses and repeats are left
 * out; at most `max`.
 */
export function askImagesIn(message: string, max = 12): AskImage[] {
  const out: AskImage[] = []
  const at = new Map<string, number>()
  const add = (src: string, alt?: string): void => {
    const s = src.trim()
    if (!s || /^data:/i.test(s) || out.length >= max) return
    const seen = at.get(s)
    if (seen !== undefined) {
      if (alt && !out[seen].alt) out[seen] = { src: s, alt }
      return
    }
    if (!/^(https?:|file:|~\/|\/)/i.test(s) && !/\.(png|jpe?g|webp|gif)(\?|$)/i.test(s)) return
    at.set(s, out.length)
    out.push(alt ? { src: s, alt } : { src: s })
  }
  if (!message) return out
  for (const im of markdownImages(message)) add(im.src, im.alt.trim() || undefined)
  // Paths named inside the ask block itself ("Which of /x/a.png or /x/b.png?").
  for (const m of message.matchAll(/```ask\s*\n([\s\S]*?)```/g))
    for (const src of imagesInText(m[1].replace(/\\"/g, '"').replace(/[",]/g, ' '))) add(src)
  return out
}

/** A web address: the window loads none (its policy) and the phone asks the Mac for files only. */
export const isWebPicture = (src: string): boolean => /^https?:/i.test(src.trim())

const plain = (s: string): string => s.toLowerCase().replace(/[`*_"“”'‘’]/g, '').replace(/\s+/g, ' ').trim()
/** What an option goes by: "A" of "A: Projects", "Option 2" and "2)" alike; then what else it says. */
const LEAD = /^(?:(?:option|version|variant) )?([a-z]|\d{1,2})(?:$|\s*[:.)\u2013\u2014]\s*|\s-\s)(.*)$/

/** A picture's caption names this option: its whole label ("2) Blue" for "2. Blue"), or only the letter or number it
 *  goes by. "1. Before" is not "1. Merge": over the option nobody sees the caption that says so. */
function names(alt: string | undefined, label: string): boolean {
  const a = plain(alt ?? '')
  const l = plain(label)
  if (!a || !l) return false
  if (a === l) return true
  const [, lead, rest] = LEAD.exec(a) ?? []
  const [, goesBy, says] = LEAD.exec(l) ?? []
  return !!lead && lead === goesBy && (!rest || rest === says)
}

/**
 * Each option with its own picture: then every one is marked with its option and shown there. The caption says which
 * (`![A: Projects](…)`), so the ask block stays as it is and an app that knows nothing of it shows them above the
 * question. An option without one, or with two, and all of them stay above with their captions: a half-filled row
 * would mislead.
 */
export function withOptions(images: AskImage[], options: readonly { label: string }[]): AskImage[] {
  if (options.length < 2) return images
  const of = images.map((im) => {
    if (isWebPicture(im.src)) return -1
    const hits = options.flatMap((o, i) => (names(im.alt, o.label) ? [i] : []))
    return hits.length === 1 ? hits[0] : -1
  })
  if (!options.every((_, i) => of.filter((x) => x === i).length === 1)) return images
  return images.map((im, i) => (of[i] < 0 ? im : { ...im, option: of[i] }))
}

/** Much taller than wide (a phone's screen, a long sheet): whole in a wide tile it would be a sliver. */
export const isTall = (im: Pick<AskImage, 'w' | 'h'>): boolean => !!im.w && !!im.h && im.h > im.w * 1.2

/** Every picture once, in order: the ask's first, then the agent's others (for the lightbox). */
export function galleryOf(first: string[], rest: string[]): string[] {
  return [...new Set([...first, ...rest])]
}
