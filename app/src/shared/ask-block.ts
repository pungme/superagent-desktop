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
  options: { label: string; hint?: string; cut?: string }[]
  /** What the agent does after the choice, in one line ("After you choose, it runs the capture
   *  pass"): from the block's own `next`, else the sentence right before the block. Shown on the
   *  Conductor card and sent to the phone with the question. */
  next?: string
  /** A technical question in plain words, by the agent itself (ask-plain.ts): read it with `plainOf`. What that shortens or drops is in `cut`. */
  plain?: string
  /** Not all of it was read: a field nested too deep, a choice without a label, or too much text (`tooLong`). Never harmless (`askRisk`). */
  unread?: true
  /** Words that belong to the question and are not shown with it: what was shortened or left out for display, whole (an
   *  option has its own), and the sentence before a block with a scope. Read by the risk checks only, never drawn and no
   *  part of its identity. Every source is added to the others; an agent's own `cut` never replaces them. */
  cut?: string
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

/** Text that is the same whatever order an object's keys were written in, and different for any other value. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`
  if (!v || typeof v !== 'object') return JSON.stringify(v)
  const o = v as Record<string, unknown>
  return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${stable(o[k])}`).join(',')}}`
}

/** Stands between two texts in `cut`, so that one that is JSON is still read as JSON (`jsonWords`). Also a line end for the risk check. */
const GAP = '\n\u2029\n'

/** Several `cut`s as one, each still a text of its own. */
export const joinCut = (...parts: (string | undefined)[]): { cut?: string } => {
  const cut = parts.filter(Boolean).join(GAP)
  return cut ? { cut } : {}
}

/** An option's hint as it is drawn: one that was shortened ends in "…". Only drawn: the hint itself is part of what is compared (`askScope`). */
export function shownHint(o: { hint?: string; cut?: string }): string | undefined {
  const flat = (t: string): string => t.replace(/\s+/g, ' ').trim()
  const hint = flat(o.hint ?? '')
  if (!hint || hint.endsWith('…')) return o.hint
  const more = (o.cut ?? '').split(GAP).some((t) => flat(t).length > hint.length && flat(t).startsWith(hint))
  return more ? `${o.hint!.trimEnd()}…` : o.hint
}

/** `cut` for words shown shorter than they are; nothing when all of them are shown. */
export function cutFrom(...pairs: [whole: unknown, shown: string | undefined][]): { cut?: string } {
  const flat = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '')
  const gone = pairs.filter(([whole, shown]) => flat(whole).length > flat(shown).length || (flat(whole) !== flat(shown) && /…$/.test(shown ?? '')))
  return joinCut(...gone.map(([whole]) => whole as string))
}

/** Deeper than anybody writes; some thousand levels more and reading it runs out of stack. */
const TOO_DEEP = 200

/** Is a value nested deeper than `TOO_DEEP`? Without recursion, which is what such a value breaks. */
export function tooDeep(v: unknown): boolean {
  let level: unknown[] = [v]
  for (let depth = 0; level.length; depth++) {
    if (depth > TOO_DEEP) return true
    level = level.flatMap((x) => (x && typeof x === 'object' ? Object.values(x) : []))
  }
  return false
}

/** More text than anybody puts in a question (the longest message kept so far has 41 KB); reading some MB for risky words holds the app up for seconds. */
export const TOO_LONG = 100_000

type Texts = Pick<ChoiceSpec, 'question' | 'scope' | 'next' | 'plain' | 'cut' | 'options'>

/** Is there more text in a question than the risk checks read? All of it counts together, shown or not. */
export function tooLong(spec: Texts): boolean {
  let n = 0
  for (const t of [spec.question, spec.scope, spec.next, spec.plain, spec.cut]) n += t?.length ?? 0
  for (const o of spec.options) n += o.label.length + (o.hint?.length ?? 0) + (o.cut?.length ?? 0)
  return n > TOO_LONG
}

/** A question with too much text says so itself: it is never harmless because nobody read it. */
export const markLong = <T extends Texts & Pick<ChoiceSpec, 'unread'>>(spec: T): T =>
  tooLong(spec) ? { ...spec, unread: true } : spec

/** A field of an ask block as text: words as they are, anything else an agent wrote there as its JSON; undefined when there is none. */
export function fieldText(v: unknown): string | undefined {
  if (v == null || v === '') return undefined
  return typeof v === 'string' ? v : stable(v)
}

type Fields = Record<string, (v: unknown, of: object) => boolean>
const ANY = (): boolean => true
/**
 * The fields of a question the code reads or writes itself, each with the shape it has then. `agent` and `ask` are the
 * relay's (`withAskRef`); pictures are never a field, they come from the message (`askImagesIn`). A new field that is
 * read or written somewhere belongs here, or its words count as the agent's own.
 */
export const QUESTION_FIELDS: Fields = {
  question: ANY,
  scope: ANY,
  next: ANY,
  options: ANY,
  cut: ANY,
  unread: ANY,
  multiple: (v) => typeof v === 'boolean',
  // Read where it is shown; what is not shown of it counts as words.
  plain: (v, of) => typeof v === 'string' && v.replace(/\s+/g, ' ').trim() === (plainOf(of) ?? ''),
  agent: (v) => typeof v === 'number' || (typeof v === 'string' && /^\s*#?\d{1,6}\s*$/.test(v)),
  ask: (v) => typeof v === 'string' && /^\s*#?\d{1,6}\/[0-9a-f]{8}\s*$/.test(v)
}
export const OPTION_FIELDS: Fields = { label: ANY, hint: ANY, cut: ANY }

/**
 * What an agent wrote in fields nobody reads (`{"label":"Yes","description":"Deploys it"}`), for `cut`: each with its
 * name, which can say it all (`"deploys":true`), and as JSON, so that it never looks like the rest of a shortened hint
 * (`shownHint`). One nested too deep is left out: whoever calls says `unread` then. Nothing that `had` already holds.
 */
export function extraWords(o: object, known: Fields, had?: unknown): string | undefined {
  const held = `${GAP}${typeof had === 'string' ? had : ''}${GAP}`
  return joinCut(
    ...Object.entries(o)
      .filter(([k, v]) => v !== undefined && !(Object.hasOwn(known, k) && (v === null || known[k](v, o))) && !tooDeep(v))
      .map(([k, v]) => stable({ [k]: v }))
      .filter((t) => !held.includes(`${GAP}${t}${GAP}`))
  ).cut
}

const ESCAPES: Record<string, string> = { b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' }

/**
 * The words in a field that is JSON (`fieldText`), for a check that looks for words: there a line break is the letters
 * \n stuck to the next word ("build\ndelete"), and marks or a code name's joints stand between others. Read IN ADDITION
 * to the field as it is, never instead: it only finds more. '' for a field that is plain words. Never shown or compared.
 * Also JSON in the middle of a sentence, and a piece of it that kept only its escapes.
 */
export function jsonWords(text: string | undefined): string {
  if (text?.includes(GAP)) return [jsonIn(text), ...text.split(GAP).map(jsonIn)].filter(Boolean).join('\n')
  return jsonIn(text)
}

/** A field that is JSON, or holds some: a bracket with a value behind it, or the letters of an escape. */
const HOLDS_JSON = /^\s*[{[]|[{[]\s*(?:\\*"|[{[]|-?\d|true\b|false\b|null\b)|\\(?:[bfnrt]|u[\da-fA-F]{4})/

function jsonIn(text: string | undefined): string {
  if (!text || !HOLDS_JSON.test(text)) return ''
  const forms: string[] = []
  // A text inside may be JSON itself, escaped once more.
  for (let t = text, level = 0; level < 4; level++) {
    const read = t.replace(/\\(?:u([\da-fA-F]{4})|(.))/g, (_all, hex?: string, c?: string) =>
      hex ? String.fromCharCode(parseInt(hex, 16)) : (ESCAPES[c!] ?? c!)
    )
    const bare = read.replace(/[\s"{}[\],:]+/g, ' ')
    // git_push, autoDeploy; then also changeTheDNSSettings and cut215.
    const names = bare.replace(/_+/g, ' ').replace(/(\p{Ll}|\d)(?=\p{Lu})/gu, '$1 ')
    forms.push(read, bare, names, names.replace(/(\p{Lu})(?=\p{Lu}\p{Ll})/gu, '$1 ').replace(/(\p{L})(?=\d)/gu, '$1 '))
    if (read === t) break
    t = read
  }
  return forms.join('\n')
}

/** A number as it was written: 1.10 and 1.1 are two versions, and a long one loses its last digits when read. */
const asWritten = (_key: string, v: unknown, at?: { source?: string }): unknown =>
  typeof v === 'number' && at?.source ? at.source : v

/**
 * A parsed block with every field a reader draws or compares as text. An agent once wrote
 * `"scope": {"commit": …}`: drawn as it was, it took the whole conversation down (2027-01-02). It is never
 * dropped, the answer stays tied to it. Options that say nothing are left out; null when none is left.
 * A field nested too deep to read, or a choice without a label, is left out, and the question then says so (`unread`).
 * A field nobody reads is left out too, its words go to `cut` (`extraWords`).
 */
export function textSpec(value: unknown): ChoiceSpec | null {
  if (!value || typeof value !== 'object') return null
  let unread = false
  const read = <T>(v: T): T | undefined => (tooDeep(v) ? ((unread = true), undefined) : v)
  const { question, scope, next, options, ...rest } = value as Record<string, unknown>
  if (!Array.isArray(options)) return null
  const said = options.flatMap((o: unknown) => {
    const all = (o && typeof o === 'object' && !Array.isArray(o) ? o : { label: o }) as Record<string, unknown>
    Object.values(all).forEach(read)
    const [l, h, c] = [all.label, all.hint, all.cut].map((v) => fieldText(read(v)))
    const cut = joinCut(c, extraWords(all, OPTION_FIELDS, c))
    if (!l?.trim() && o && typeof o === 'object') unread = true
    return l?.trim() ? [{ label: l, ...(h ? { hint: h } : {}), ...cut }] : []
  })
  if (!said.length) return null
  const text = { question: fieldText(read(question)), scope: fieldText(read(scope)), next: fieldText(read(next)) }
  const own = fieldText(read(rest.cut))
  // Cleaned here, so that no reader and no phone ever gets it as the agent wrote it.
  const plain = plainOf({ plain: rest.plain, question: text.question })
  // A known field stays as it is; one in a shape nobody reads also counts as words.
  const more = Object.fromEntries(Object.entries(rest).filter(([k, v]) => read(v) !== undefined && k !== 'cut' && k !== 'plain' && Object.hasOwn(QUESTION_FIELDS, k)))
  return markLong({
    ...more,
    ...Object.fromEntries(Object.entries(text).filter(([, t]) => t !== undefined)),
    ...(plain ? { plain } : {}),
    ...joinCut(own, extraWords({ ...rest, question: text.question }, QUESTION_FIELDS, own)),
    options: said,
    ...(unread ? { unread: true } : {})
  } as ChoiceSpec)
}

export function parseChoiceSpec(source: string): ChoiceSpec | null {
  const trimmed = source.trim()
  const candidates = [trimmed, closeTruncatedJson(trimmed)].filter(
    (candidate): candidate is string => candidate !== null
  )
  for (const candidate of candidates) {
    try {
      const read = JSON.parse(candidate)
      const scoped = read?.scope != null && typeof read.scope !== 'string' && !tooDeep(read) ? JSON.parse(candidate, asWritten).scope : read?.scope
      const value = textSpec(read && typeof read === 'object' ? { ...read, scope: scoped } : read)
      if (value) return value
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
  // The line before the block loses its "_" to be shown; in a name ({"ship_it":true}) it parts two words.
  const named = ask.next || !text.includes('_') ? undefined : nextLine(text, ask, /[`*#>]+/g)
  // Of a very long message only the end was looked at for that line.
  const unread = ask.unread || (!ask.next && lastBlockAt(text) > TOO_LONG) ? { unread: true as const } : {}
  // With a scope the block is the question's identity (shared/ask-link.ts `askSig`): passed on as it was written.
  if (ask.scope) {
    const options = ask.options.filter((o) => o && typeof o.label === 'string')
    // The sentence before the block is no part of it, but it says what comes next: the risk checks read it all the same.
    return markLong({ ...ask, multiple: !!ask.multiple, ...joinCut(ask.cut, ...(ask.next ? [] : [nextLine(text, ask), named])), ...unread, options })
  }
  const whole = nextLine(text, ask)
  const next = whole && whole.length > 200 ? whole.slice(0, 197).trimEnd() + '…' : whole
  const valid = ask.options.filter((o) => o && typeof o.label === 'string')
  // The options that are not shown count too: what the question offers is risky or not as the agent wrote it.
  const hidden = valid.slice(8).flatMap((o): [unknown, undefined][] => [[o.label, undefined], [o.hint, undefined], [o.cut, undefined]])
  const cut = joinCut(ask.cut, cutFrom([whole, next], ...hidden).cut, named === whole ? undefined : named)
  return markLong({
    question: ask.question,
    multiple: !!ask.multiple,
    ...(next ? { next } : {}),
    ...(ask.plain ? { plain: ask.plain } : {}),
    ...unread,
    ...cut,
    options: valid.slice(0, 8).map((o) => {
      const label = o.label.slice(0, 120)
      const hint = o.hint ? String(o.hint).slice(0, 200) : undefined
      const gone = joinCut(o.cut, cutFrom([o.label, label], [o.hint, hint]).cut)
      return { label, ...(hint ? { hint } : {}), ...gone }
    })
  })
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

/** Where a message's last ask block starts, -1 without one. */
function lastBlockAt(text: string): number {
  let at = -1
  for (const m of text.matchAll(new RegExp(ASK_RE.source, 'g'))) at = m.index
  return at
}

/**
 * One line on what happens after the choice: the block's own `next` when the agent wrote one,
 * else the last sentence of its prose right before the block (where agents say "Next I'd …"),
 * when that is not just the question again.
 */
function nextLine(text: string, ask: ChoiceSpec, marks = /[`*_#>]+/g): string | undefined {
  const own = typeof ask.next === 'string' ? ask.next.replace(/\s+/g, ' ').trim() : ''
  if (own) return own
  const at = lastBlockAt(text)
  if (at < 0) return undefined
  const prose = text
    .slice(Math.max(0, at - TOO_LONG), at)
    .replace(/```[\s\S]*?```/g, ' ')
    // Bounded: thousands of "![" without an end took seconds.
    .replace(/!\[[^\]]{0,10000}\]\([^)]{0,10000}\)/g, ' ')
    .replace(marks, '')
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
  return last
}
