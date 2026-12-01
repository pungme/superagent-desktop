import { parseChoiceSpec, ASK_RE, type ChoiceSpec } from '../../../shared/ask-block'

export type { ChoiceSpec }

/** One segment of an assistant message: prose (markdown) or a choices block. */
export type AssistantSegment = { md: string } | { ask: ChoiceSpec }

/**
 * Split an assistant message into markdown runs and ```ask choice blocks. A
 * malformed block is left as prose; an unclosed one (still streaming) is hidden
 * until its closing fence arrives, so the raw JSON never flashes on screen.
 */
export function splitAssistant(text: string): AssistantSegment[] {
  const out: AssistantSegment[] = []
  let last = 0
  let m: RegExpExecArray | null
  ASK_RE.lastIndex = 0
  while ((m = ASK_RE.exec(text))) {
    const spec = parseChoiceSpec(m[1])
    if (!spec) continue // leave malformed blocks in the surrounding prose
    if (m.index > last) out.push({ md: text.slice(last, m.index) })
    out.push({ ask: spec })
    last = ASK_RE.lastIndex
  }
  let tail = text.slice(last)
  const open = tail.indexOf('```ask')
  if (open >= 0 && tail.indexOf('```', open + 6) < 0) tail = tail.slice(0, open)
  if (tail.trim()) out.push({ md: tail })
  return out
}

/**
 * Clickable options Claude offered via an ```ask block. Single-select sends the
 * pick immediately; multi-select collects checks and sends on "Send". The answer
 * goes back as the user's next message (which reaches Claude right away).
 */

/** A picture lifted out of the prose into the question it goes with. */
export interface LiftedImage {
  src: string
  alt: string
}

/** An assistant message's segments, with each question carrying the pictures shown just before it. */
export type LiftedSegment = { md: string } | { ask: ChoiceSpec; images?: LiftedImage[] }

const IMG = /!\[([^\]\n]*)\]\(\s*(<[^>\n]+>|[^)\s]+)(?:\s+"[^"\n]*")?\s*\)/g
// A line that is nothing but pictures (a list bullet, a few side by side), no words.
const IMAGE_LINE =
  /^\s*(?:[-*+]\s+)?(?:!\[[^\]\n]*\]\(\s*(?:<[^>\n]+>|[^)\s]+)(?:\s+"[^"\n]*")?\s*\)\s*)+$/

/**
 * Moves the pictures an agent showed right before its question into that question (2026-12-01:
 * "if agent wants to show the design, put it there"): every line of the prose before an ask block
 * (back to the previous one) that holds only pictures leaves the prose and rides on the ask
 * segment, in order, with its alt text. A picture inside a sentence stays where it is, and so does
 * anything inside code. Prose left empty is dropped.
 */
export function liftAskImages(segs: AssistantSegment[]): LiftedSegment[] {
  if (!segs.some((s) => 'ask' in s)) return segs
  const out: LiftedSegment[] = []
  let pending: { at: number; images: LiftedImage[] }[] = []
  for (const seg of segs) {
    if ('md' in seg) {
      const images: LiftedImage[] = []
      let fence = false
      const kept = seg.md.split('\n').filter((line) => {
        if (/^\s*(```|~~~)/.test(line)) fence = !fence
        if (fence || !IMAGE_LINE.test(line)) return true
        IMG.lastIndex = 0
        for (let m = IMG.exec(line); m; m = IMG.exec(line))
          images.push({ alt: m[1].trim(), src: m[2].replace(/^<|>$/g, '') })
        return false
      })
      pending.push({ at: out.length, images })
      out.push({ md: kept.join('\n') })
      continue
    }
    const images = pending.flatMap((p) => p.images)
    // Only prose that gave up a picture is rewritten; the rest keeps its text exactly.
    for (const p of pending) if (!p.images.length) out[p.at] = segs[p.at] as LiftedSegment
    pending = []
    out.push(images.length ? { ask: seg.ask, images } : { ask: seg.ask })
  }
  // Prose after the last question keeps its pictures.
  for (const p of pending) out[p.at] = segs[p.at] as LiftedSegment
  return out.filter((s) => !('md' in s) || s.md.trim())
}
