/**
 * The ```ask block: clickable options an agent ends a message with. Pure helpers shared by the
 * renderer (chat, the agent inspector), main (what the Conductor reads) and tests.
 */
export interface ChoiceSpec {
  question?: string
  multiple?: boolean
  options: { label: string; hint?: string }[]
  /** Made by the app from a plain-text question (`textAsk`), not an ask block the agent wrote. */
  fromText?: true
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

/** A choice the app made from a plain-text question (no ask block): the card adds a Reply button. */
export interface TextChoice extends ChoiceSpec {
  /** Built from the agent's words, not an ask block it wrote. */
  fromText: true
}

/** "Shall I…?", "Want me to…?", "Should I…?", "OK to…?": a question a yes or a no answers. */
const YES_NO =
  /^(?:so,? |ok(?:ay)?,? |and |then,? )?(?:shall|should|can|may|could) (?:i|we)\b|^(?:do you |would you )?(?:want|like) me to\b|^(?:is it |is that )?ok(?:ay)? (?:to|if)\b|^(?:go ahead|good to go|ready to (?:ship|push|merge|release|go))\b|^(?:do|would) you (?:want|like) (?:me|us) to\b|^(?:are you|is it) (?:ok|okay|fine|happy) (?:with|if|to)\b/i

/** A go asked for in a NEEDS YOU line: "your go for…", "approval to…", "OK to push". */
const GO_WORDS =
  /\b(?:go(?:-ahead)?|approval|approve|ok(?:ay)?|confirm(?:ation)?|sign[- ]?off|yes)\b/i

function plainForQuestion(text: string): string {
  return withoutAsk(text)
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/[`*_#>]+/g, '')
    .trim()
}

/**
 * The question a worker left open in plain words, as a choice the card can show with buttons:
 * its "NEEDS YOU: <what>" status line, or a question its reply ENDS with. Yes/no questions get
 * "Yes, go ahead" / "No"; any other question has no options (the card offers Reply). A question in
 * the middle of a report, or a quoted one, is not left open. Null when nothing is asked.
 */
export function textAsk(text: string): TextChoice | null {
  if (extractAsk(text)) return null
  const body = plainForQuestion(text)
  if (!body) return null
  const lines = body
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  // The status line agents are asked to end with.
  for (const raw of lines.slice(-3).reverse()) {
    const m = /^(?:status\s*[:-]\s*)?NEEDS YOU\b\s*[:\-—–]?\s*(.*)$/.exec(raw)
    if (!m) continue
    const what = m[1].trim().replace(/[.]$/, '')
    if (!what) return null
    return {
      fromText: true,
      question: what.charAt(0).toUpperCase() + what.slice(1),
      options: GO_WORDS.test(what) ? [{ label: 'Yes, go ahead' }, { label: 'No, wait' }] : []
    }
  }
  // The last paragraph, ending with a question mark (quotes and brackets allowed after it), or
  // with "Tell me if you want …" / "Let me know whether …", a question in all but its mark.
  const last = lines[lines.length - 1].replace(/^[-•]\s+/, '')
  const sentences = last.split(/(?<=[.!?])\s+(?=[A-Z"“'(])/)
  const q = sentences[sentences.length - 1].trim()
  // Strip quoted words first: "its message says \"Ready to ship?\"" asks the person nothing.
  const unquoted = last.replace(/"[^"]*"|“[^”]*”/g, '').trim()
  const asked =
    /\?\s*[')\]]*\s*$/.test(unquoted) ||
    /^(?:please )?(?:tell me|let me know|say)\b[^.?!]{0,30}\b(?:if|whether|which|what|how)\b[^.?!]{0,30}\byou\b/i.test(
      q
    )
  if (!asked) return null
  // A question that only quotes someone ("…its message says \"Ready?\"") is not one to the person.
  if (/^["“'‘]/.test(q) || q.length < 8) return null
  return {
    fromText: true,
    question: q.length > 240 ? q.slice(0, 237).trimEnd() + '…' : q,
    options: YES_NO.test(q) ? [{ label: 'Yes, go ahead' }, { label: 'No' }] : []
  }
}

/** What a worker leaves for the person to answer: its ask block, else a plain-text question. */
export function openQuestion(text: string): ChoiceSpec | TextChoice | null {
  return pendingAsk(text) ?? textAsk(text)
}
