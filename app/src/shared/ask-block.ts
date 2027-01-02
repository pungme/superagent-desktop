/**
 * The ```ask block: clickable options an agent ends a message with. Pure helpers shared by the
 * renderer (chat, the agent inspector), main (what the Conductor reads) and tests.
 */
import { plainOf } from './ask-plain'

export interface ChoiceSpec {
  question?: string
  /** Exact work revision, commit/version and target. Change it when the proposed work changes. */
  scope?: string
  multiple?: boolean
  options: { label: string; hint?: string }[]
  /** What the agent does after the choice, in one line ("After you choose, it runs the capture
   *  pass"): from the block's own `next`, else the sentence right before the block. Shown on the
   *  Conductor card and sent to the phone with the question. */
  next?: string
  /** A technical question in plain words, by the agent itself (ask-plain.ts): read it with `plainOf`. */
  plain?: string
}

export const ASK_RE = /```ask\s*\n([\s\S]*?)```/g

/**
 * Models occasionally finish an otherwise valid ask payload one or two closing
 * delimiters early. Repair only that EOF truncation: mismatched delimiters,
 * unterminated strings, and every other syntax error still fail normally.
 */
function closeTruncatedJson(source: string): string | null {
  const stack: ('}' | ']')[] = []
  let inString = false
  let escaped = false

  for (const char of source) {
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') inString = true
    else if (char === '{') stack.push('}')
    else if (char === '[') stack.push(']')
    else if (char === '}' || char === ']') {
      if (stack.pop() !== char) return null
    }
  }

  if (inString || escaped || stack.length === 0) return null
  return source + stack.reverse().join('')
}

export function parseChoiceSpec(source: string): ChoiceSpec | null {
  const trimmed = source.trim()
  const candidates = [trimmed, closeTruncatedJson(trimmed)].filter(
    (candidate): candidate is string => candidate !== null
  )
  for (const candidate of candidates) {
    try {
      const value = JSON.parse(candidate)
      if (value && Array.isArray(value.options) && value.options.length) {
        // Cleaned here, so that no reader and no phone ever gets it as the agent wrote it.
        const plain = plainOf(value)
        if (plain) value.plain = plain
        else delete value.plain
        return value as ChoiceSpec
      }
    } catch {
      // Try the narrowly repaired candidate, if one exists.
    }
  }
  return null
}

/** Every valid ask block of a message, in order. */
export function extractAsks(text: string): ChoiceSpec[] {
  return [...text.matchAll(new RegExp(ASK_RE.source, 'g'))].flatMap((m) => parseChoiceSpec(m[1]) ?? [])
}

/** The last valid ask block of a message (what is still open), or null. */
export function extractAsk(text: string): ChoiceSpec | null {
  let found: ChoiceSpec | null = null
  const re = new RegExp(ASK_RE.source, 'g')
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) found = parseChoiceSpec(m[1]) ?? found
  return found
}

/** A message with its ask blocks cut out. */
export function withoutAsk(text: string): string {
  return text.replace(new RegExp(ASK_RE.source, 'g'), '').trim()
}

/** The last `max` characters, starting at a line or word break, with a leading "…" when cut. */
export function clipTail(text: string, max: number): string {
  if (text.length <= max) return text
  let cut = text.slice(text.length - max)
  const nl = cut.indexOf('\n')
  const sp = cut.indexOf(' ')
  const at = nl >= 0 && nl < 200 ? nl + 1 : sp >= 0 && sp < 60 ? sp + 1 : 0
  cut = cut.slice(at)
  return '…' + cut
}

/**
 * A worker's message as the Conductor reads it: the END of the prose is kept (where the question
 * is), and an ask block is passed whole and structured, never clipped by the prose budget.
 */
export function forConductor(text: string, max = 2400): string {
  const ask = extractAsk(text)
  if (!ask) return clipTail(text.trim(), max)
  const prose = clipTail(withoutAsk(text), max)
  return `${prose}\n[ASK BLOCK the agent ended with — the person has not answered it: ${JSON.stringify(ask)}]`
}

/** The question/options a message leaves open, only when it is the latest thing said. */
export function pendingAsk(text: string): ChoiceSpec | null {
  const ask = extractAsk(text)
  if (!ask) return null
  // With a scope the block is the question's identity (shared/ask-link.ts `askSig`): passed on as it was written.
  if (ask.scope) {
    const options = ask.options.filter((o) => o && typeof o.label === 'string')
    return { ...ask, multiple: !!ask.multiple, options }
  }
  const next = nextLine(text, ask)
  return {
    question: ask.question,
    multiple: !!ask.multiple,
    ...(next ? { next } : {}),
    ...(ask.plain ? { plain: ask.plain } : {}),
    options: ask.options
      .filter((o) => o && typeof o.label === 'string')
      .slice(0, 8)
      .map((o) => ({
        label: o.label.slice(0, 120),
        ...(o.hint ? { hint: String(o.hint).slice(0, 200) } : {})
      }))
  }
}

function plainForQuestion(text: string): string {
  return withoutAsk(text)
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/[`*_#>]+/g, '')
    .trim()
}

/**
 * The question a reply ENDS on in plain words ("Shall I cut a beta?", "Tell me if you want …"),
 * or null. Only a hint for the state rules: a plain question is never Needs you (nothing to click,
 * 2026-11-30), it makes an unfinished agent "Waiting · your answer". A question in the middle of a
 * report, a quoted one, or one with an ask block is not this.
 */
export function endsOnQuestion(text: string): string | null {
  if (extractAsk(text)) return null
  const lines = plainForQuestion(text)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  if (!lines.length) return null
  const last = lines[lines.length - 1].replace(/^[-•]\s+/, '')
  const sentences = last.split(/(?<=[.!?])\s+(?=[A-Z"“'(])/)
  const q = sentences[sentences.length - 1].trim()
  // Quoted words are someone else's: "its message says \"Ready to ship?\"" asks nothing.
  const unquoted = last.replace(/"[^"]*"|“[^”]*”/g, '').trim()
  const asked =
    /\?\s*[')\]]*\s*$/.test(unquoted) ||
    /^(?:please )?(?:tell me|let me know|say)\b[^.?!]{0,30}\b(?:if|whether|which|what|how)\b[^.?!]{0,30}\byou\b/i.test(
      q
    )
  if (!asked || /^["“'‘]/.test(q) || q.length < 8) return null
  return q
}

/**
 * One line on what happens after the choice: the block's own `next` when the agent wrote one,
 * else the last sentence of its prose right before the block (where agents say "Next I'd …"),
 * when that is not just the question again.
 */
function nextLine(text: string, ask: ChoiceSpec): string | undefined {
  const own = typeof ask.next === 'string' ? ask.next.replace(/\s+/g, ' ').trim() : ''
  const cut = (t: string): string => (t.length > 200 ? t.slice(0, 197).trimEnd() + '…' : t)
  if (own) return cut(own)
  const m = new RegExp(ASK_RE.source, 'g')
  let at = -1
  let r: RegExpExecArray | null
  while ((r = m.exec(text))) at = r.index
  if (at < 0) return undefined
  const prose = text
    .slice(0, at)
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/[`*_#>]+/g, '')
    .trim()
  const para =
    prose
      .split(/\n\s*\n/)
      .pop()
      ?.replace(/\s+/g, ' ')
      .trim() ?? ''
  const last =
    para
      .split(/(?<=[.!?])\s+/)
      .pop()
      ?.trim() ?? ''
  if (last.length < 12 || last.endsWith('?')) return undefined
  const q = (ask.question ?? '').toLowerCase()
  if (q && (last.toLowerCase().includes(q) || q.includes(last.toLowerCase()))) return undefined
  return cut(last)
}
