/**
 * The ```ask block: clickable options an agent ends a message with. Pure helpers shared by the
 * renderer (chat, the agent inspector), main (what the Conductor reads) and tests.
 */
export interface ChoiceSpec {
  question?: string
  multiple?: boolean
  options: { label: string; hint?: string }[]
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
        return value as ChoiceSpec
      }
    } catch {
      // Try the narrowly repaired candidate, if one exists.
    }
  }
  return null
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
  return {
    question: ask.question,
    multiple: !!ask.multiple,
    options: ask.options
      .filter((o) => o && typeof o.label === 'string')
      .slice(0, 8)
      .map((o) => ({
        label: o.label.slice(0, 120),
        ...(o.hint ? { hint: String(o.hint).slice(0, 200) } : {})
      }))
  }
}
