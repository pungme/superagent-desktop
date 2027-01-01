/**
 * One question, wherever it shows (2026-11-30: "if i answer something on the right side, it should
 * also update on conductor that i have selected an option"). An agent's ask block shows in its own
 * chat and on its card; the Conductor (Main) relays it word for word into its own chat. Those are
 * the SAME question: answering any copy answers all of them, and a stale copy can never send a
 * second answer. Pure rules: the key of a question, which agent's ask a relayed copy is, what a copy
 * shows, and whether a click may still answer. main/ask-ledger.ts keeps the records.
 */
import { extractAsk, type ChoiceSpec } from './ask-block'

/** Lowercase, plain spaces, no quotes or markdown: how two copies of one sentence compare. */
export function norm(s: string | undefined): string {
  return (s ?? '')
    .toLowerCase()
    .replace(/[`*_"“”'‘’]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Everything the person agrees to besides the words: the scope, the hints, what comes next. */
export function askScope(spec: ChoiceSpec): string {
  return JSON.stringify([spec.scope ?? '', spec.next ?? '', !!spec.multiple,
    spec.options.map((o) => [o.label, o.hint ?? '']).sort(([a], [b]) => a.localeCompare(b))])
}

/** A question's words and its options' labels, in order: all a block without a scope says it is. */
export function wordsSig(spec: Pick<ChoiceSpec, 'question' | 'options'>): string {
  return `${norm(spec.question)}|${spec.options.map((o) => norm(o.label)).join('|')}`
}

/** A question's identity inside one chat. With a scope, another commit, version or target is another question. */
export function askSig(spec: ChoiceSpec): string {
  return spec.scope ? `${wordsSig(spec)}|scope:${askScope(spec)}` : wordsSig(spec)
}

/** Where a question lives: a chat and its signature. */
export function askKey(chatId: string, spec: ChoiceSpec): string {
  if (!spec.scope) return `${chatId}#${askSig(spec)}`
  const ref = parseAskRef((spec as { ask?: unknown }).ask)
  const agent = (spec as { agent?: unknown }).agent
  const relay = ref ? `${ref.ticket}/${ref.hash}` : typeof agent === 'number' || typeof agent === 'string' ? String(agent) : ''
  return `${chatId}#${askSig(spec)}${relay ? '|relay:' + relay : ''}`
}

/** A short, stable hash of a question's signature (FNV-1a, 8 hex). */
export function sigHash(sig: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < sig.length; i++) {
    h ^= sig.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

/**
 * The hidden reference an agent's ask carries when Main is shown it (`"ask": "224/1a2b3c4d"`): the
 * agent's number and the hash of its OWN question. Main copies it into its relayed block, so the
 * copy finds the agent's ask even when Main prefixed, reworded or trimmed the words (2026-12-01,
 * #224: the copy had no time and stayed open).
 */
export function askRef(ticket: number, spec: ChoiceSpec): string {
  return `${ticket}/${sigHash(askSig(spec))}`
}

export function parseAskRef(v: unknown): { ticket: number; hash: string } | null {
  if (typeof v !== 'string') return null
  const m = /^#?(\d{1,6})\/([0-9a-f]{8})$/.exec(v.trim())
  return m ? { ticket: Number(m[1]), hash: m[2] } : null
}

/**
 * The agent's message as Main is shown it: its LAST ask block gets `"agent"` and `"ask"` (the
 * reference above), so a relay that copies the block carries them. Nothing else changes.
 */
export function withAskRef(text: string, ticket: number | null): string {
  if (ticket == null || !text.includes('```ask')) return text
  const re = /```ask\s*\n([\s\S]*?)```/g
  let last: RegExpExecArray | null = null
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) last = m
  if (!last) return text
  let obj: Record<string, unknown>
  try {
    obj = JSON.parse(last[1])
  } catch {
    return text
  }
  if (!obj || !Array.isArray(obj.options)) return text
  const spec = obj as unknown as ChoiceSpec
  const tagged = { ...obj, agent: ticket, ask: askRef(ticket, spec) }
  return (
    text.slice(0, last.index) +
    '```ask\n' +
    JSON.stringify(tagged) +
    '\n```' +
    text.slice(last.index + last[0].length)
  )
}

/**
 * The Conductor prefixes a relayed question with the agent's number and title
 * ("#123 WD-231 Recommendation score badge: Merge advertiser PR #132 …?"). The question without
 * that lead, for comparing with the agent's own words.
 */
export function stripRelayLead(question: string, title?: string): string {
  let q = question.trim()
  const start = q
  // "#224 ", "WD-231 ", "#123 WD-231 " — the Conductor's id for the agent (number or ticket key).
  q = q.replace(/^#\d{1,6}\b\s*/, '').replace(/^[A-Z][A-Z0-9]{1,9}-\d{1,6}\b\s*[:\-—–]?\s*/, '')
  if (q === start) return q
  if (title) {
    // The title itself (its own key removed), then ":" / "—" / "-".
    const t = title.trim().replace(/^[A-Z][A-Z0-9]{1,9}-\d{1,6}\b\s*[:\-—–]?\s*/, '')
    const at = t ? q.toLowerCase().indexOf(t.toLowerCase()) : -1
    if (at >= 0 && at < 24) {
      const rest = q.slice(at + t.length).replace(/^\s*[:\-—–]\s*/, '')
      if (rest.length >= 8) return rest
    }
  }
  const colon = /^[^:?]{1,90}:\s+/.exec(q)
  return colon && q.length - colon[0].length >= 8 ? q.slice(colon[0].length) : q
}

/** The ticket key a relayed question opens with ("WD-231 Title: …"), or null. */
export function leadKey(question: string | undefined): string | null {
  const m = /^\s*(?:#\d{1,6}\s+)?([A-Z][A-Z0-9]{1,9}-\d{1,6})\b/.exec(question ?? '')
  return m ? m[1] : null
}

/** The agent numbers a relayed copy names at its start ("#123 …"), or in an explicit `agent`. */
export function leadTicket(spec: ChoiceSpec & { agent?: unknown }): number | null {
  const own = spec.agent
  if (typeof own === 'number' && Number.isFinite(own)) return own
  if (typeof own === 'string') {
    const n = /^#?(\d{1,5})$/.exec(own.trim())
    if (n) return Number(n[1])
  }
  const m = /^\s*#(\d{1,5})\b/.exec(spec.question ?? '')
  return m ? Number(m[1]) : null
}

function words(s: string): Set<string> {
  return new Set(
    norm(s)
      .split(/[^a-z0-9#]+/)
      .filter((w) => w.length > 2)
  )
}

/** How alike two questions are, 0..1 (shared words over the smaller set). */
export function likeness(a: string, b: string): number {
  const A = words(a)
  const B = words(b)
  if (!A.size || !B.size) return 0
  let n = 0
  for (const w of A) if (B.has(w)) n++
  return n / Math.min(A.size, B.size)
}

/** The option labels of two copies are the same set (order kept by the relay, but not required). */
export function sameOptions(a: ChoiceSpec, b: ChoiceSpec): boolean {
  if (a.options.length !== b.options.length) return false
  const A = a.options.map((o) => norm(o.label)).sort()
  const B = b.options.map((o) => norm(o.label)).sort()
  return A.every((l, i) => l === B[i])
}

/** Two labels are the same option: equal, one trimmed from the other, or nearly the same words. */
function labelAlike(a: string, b: string): boolean {
  const x = norm(a).replace(/[.,;:!?]+$/, '')
  const y = norm(b).replace(/[.,;:!?]+$/, '')
  if (!x || !y) return false
  if (x === y) return true
  const [short, long] = x.length <= y.length ? [x, y] : [y, x]
  // Trimmed: most of the label kept ("Yes" is not "Yes, merge and deploy").
  if (long.startsWith(short) && short.length >= 0.6 * long.length) return true
  const A = words(x)
  const B = words(y)
  if (!A.size || !B.size) return false
  let n = 0
  for (const w of A) if (B.has(w)) n++
  return n / Math.max(A.size, B.size) >= 0.75
}

/**
 * The options of a relay that may have trimmed or lightly reworded a label: the same number, each
 * of the copy's labels alike to one of the agent's (one to one).
 */
export function alikeOptions(copy: ChoiceSpec, own: ChoiceSpec): boolean {
  if (copy.options.length !== own.options.length) return false
  const left = own.options.map((o) => o.label)
  for (const o of copy.options) {
    const i = left.findIndex((l) => labelAlike(o.label, l))
    if (i < 0) return false
    left.splice(i, 1)
  }
  return true
}

/** A copy that names a scope must be the source's question whole; one that names none never contradicts it. */
function relayScopeFits(copy: ChoiceSpec, source: ChoiceSpec, title?: string): boolean {
  if (!copy.scope) return true
  return (
    askScope(copy) === askScope(source) &&
    norm(stripRelayLead(copy.question ?? '', title)) === norm(source.question)
  )
}

/** An agent's question that a relayed copy may be (`at`: when the agent asked it). */
export interface SourceAsk {
  chatId: string
  ticket: number | null
  title: string
  spec: ChoiceSpec
  at: number
}

/**
 * Which agent's question a copy in Main's chat relays, or null when it is Main's own question.
 * The same options AND the same question (the lead "#N Title:" removed; equal, contained, or most
 * words shared). When the copy names an agent ("#123 …" or `agent: 123`), only that agent's asks
 * count; otherwise a single clear match does, and two equally good ones are no link at all.
 * Newest ask first among one agent's (an agent may ask the same thing twice).
 */
export function matchRelayed(copy: ChoiceSpec, sources: SourceAsk[]): SourceAsk | null {
  // 1. The hidden reference the agent's ask carried when Main saw it: exact, whatever the wording.
  const ref = parseAskRef((copy as { ask?: unknown }).ask)
  if (ref) {
    const hit = sources
      .filter((s) => s.ticket === ref.ticket && sigHash(askSig(s.spec)) === ref.hash)
      .sort((a, b) => b.at - a.at)[0]
    return hit && relayScopeFits(copy, hit.spec, hit.title) ? hit : null
  }
  const named = leadTicket(copy)
  // Named by its ticket key instead ("WD-231 Title: …", the Conductor's id when it has one): the
  // agents whose title carries that key, if any do.
  const key = named == null ? leadKey(copy.question) : null
  const keyed = key ? sources.filter((s) => s.title.includes(key)) : []
  const pool =
    named != null ? sources.filter((s) => s.ticket === named) : keyed.length ? keyed : sources
  const scored: { s: SourceAsk; score: number }[] = []
  for (const s of pool) {
    if (!relayScopeFits(copy, s.spec, s.title)) continue
    // Different version/PR/commit/URL identifiers are new work even if most prose matches.
    const refs = (q: string): string => JSON.stringify(
      [...new Set(stripRelayLead(q, s.title).match(/https?:\/\/[^\s)]+|[\w./-]*\d[\w./-]*/g) ?? [])].sort()
    )
    if (refs(copy.question ?? '') !== refs(s.spec.question ?? '')) continue
    const exactOpts = sameOptions(copy, s.spec)
    if (!exactOpts && !alikeOptions(copy, s.spec)) continue
    const q = norm(stripRelayLead(copy.question ?? '', s.title))
    const own = norm(s.spec.question)
    let score = 0
    if (!q && !own) score = 1
    else if (q && own && (q === own || q.includes(own) || own.includes(q))) score = 1
    else score = likeness(q, own)
    // An agent named by number, with the same (or alike) options: its words may be reworded.
    const floor = named != null ? 0.45 : 0.6
    if (score >= floor || (named != null && exactOpts && score >= 0.3))
      scored.push({ s, score: score + (exactOpts ? 0.01 : 0) })
  }
  if (!scored.length) return null
  scored.sort((a, b) => b.score - a.score || b.s.at - a.s.at)
  const best = scored[0]
  if (named == null) {
    const rival = scored.find((x) => x.s.chatId !== best.s.chatId && x.score >= best.score)
    if (rival) return null
  }
  return best.s
}

/**
 * The options an answer picked: one label, several joined by ", " (how a multi-select is sent), or
 * a label inside a relayed sentence ("The person chose: Yes, merge and deploy"). Longest labels
 * first so "Yes, merge and deploy" wins over "Yes". Empty when the answer is words of its own.
 */
export function choiceIn(text: string, spec: ChoiceSpec): string[] {
  const t = norm(text)
  if (!t) return []
  const labels = spec.options.map((o) => o.label)
  const exact = labels.find((l) => norm(l) === t)
  if (exact) return [exact]
  if (spec.multiple) {
    // "A, B" — but a label may itself hold a comma, so match labels, not pieces.
    let rest = t
    const got: string[] = []
    for (const l of [...labels].sort((a, b) => b.length - a.length)) {
      const n = norm(l)
      const i = rest.indexOf(n)
      if (i >= 0) {
        got.push(l)
        rest = rest.slice(0, i) + ' ' + rest.slice(i + n.length)
      }
    }
    if (got.length && !rest.replace(/[\s,]+/g, '')) return labels.filter((l) => got.includes(l))
  }
  // A relayed sentence that names exactly one label.
  const inside = labels.filter((l) => norm(l).length >= 3 && t.includes(norm(l)))
  const longest = inside.sort((a, b) => b.length - a.length)[0]
  if (longest && inside.every((l) => norm(longest).includes(norm(l)))) return [longest]
  return []
}

/**
 * The options a message PICKS: the whole message is one label, or several joined by ", " (how a
 * multi-select is sent). Anything else (a follow-up, a question back, a quote with words) picks
 * nothing (2026-12-01 #109: "what are the 27 columns?" settled the copy as answered).
 */
export function optionPick(text: string, spec: ChoiceSpec): string[] {
  const picked = choiceIn(text, spec)
  return picked.length && norm(text) === norm(picked.join(', ')) ? picked : []
}

/**
 * The agent itself closed its question: its status line says DONE, or it says the question no
 * longer stands ("no need to choose", "I went with B", "ignore my question").
 */
export function resolvesAsk(agentText: string): boolean {
  const t = agentText.replace(/```[\s\S]*?```/g, ' ')
  if (/^\s*\**DONE\**\s*\.?\s*$/m.test(t)) return true
  // The agent_status tool's withdrawal (shared/agent-status.ts `ASK_WITHDRAWN`).
  if (/^\s*ASK WITHDRAWN\b/m.test(t)) return true
  // The work the question blocked carries on, or the choice changes nothing (2026-12-02, #128:
  // "iCloud's pace is the same either way, so the pace choice changes nothing").
  if (
    /\b(?:(?:the|that|this|my) (?:question|choice|pace|pick|decision) (?:doesn'?t|does not|no longer|won'?t|will not) (?:matter|change anything)|(?:it|that) (?:doesn'?t|does not) matter (?:any more|anymore)|(?:choosing|picking|deciding) [^.\n]{0,60}(?:wouldn'?t|would not|won'?t|doesn'?t) change anything|(?:carrying|carries|carry) on (?:at|with|anyway)|(?:continuing|continues|continue) (?:at|with) (?:its|the|iCloud'?s|my) own)\b/i.test(
      t
    )
  )
    return true
  return /\b(no need (for you )?to (choose|pick|decide|answer)|(the|my) question (is )?(moot|no longer (applies|stands|matters))|ignore (the|my) (earlier |last )?question|never ?mind (the|my) question|i (went|'ll go|will go) with (option )?[a-z0-9])\b/i.test(
    t
  )
}

/**
 * The agent went on after the person wrote back: its reply ends with a status line that no longer
 * waits on the person (READY TO CHECK, WAITING ON CI / a release / its own run). The question was
 * answered in words, not a pick (2026-12-01, #233: "ive restarted" to "Restart into beta.88?" left
 * the card "Needs you · asks you to choose" hours after it measured beta.88 and moved on).
 */
function movedOn(agentText: string): boolean {
  const lines = agentText
    .replace(/```[\s\S]*?```/g, ' ')
    .split('\n')
    .map((l) => l.replace(/[*_`>#]+/g, '').trim())
    .filter(Boolean)
  const last = lines[lines.length - 1] ?? ''
  if (/^READY (?:TO|FOR) (?:CHECK|REVIEW|TEST)/.test(last)) return true
  const w = /^WAITING(?: ON| FOR)?\b\s*[:\-—–]?\s*(.*)$/.exec(last)
  return (
    !!w &&
    !/\b(?:you|pung|the person)\b|\byour (?:pick|choice|answer|decision|go|reply|call|ok|okay|approval|answer)\b/i.test(
      w[1]
    )
  )
}

/** A chat message as the rule reads it, oldest first. */
export interface ThreadRow {
  kind: 'user' | 'assistant'
  text: string
  at: number
  /** One of Superagent's own notices (`[Superagent] …`): never the person. */
  notice?: boolean
  /** Written by the Conductor and routed into the agent's chat (`via: 'conductor'`): not the person. */
  conductor?: boolean
}

/** One ask in a chat and what became of it. */
export interface ThreadAsk {
  spec: ChoiceSpec
  at: number
  /** The message that holds it. */
  text: string
  /** The person's message that PICKED its options, when there is one. */
  answerText?: string
  /** Why it is no longer open: an option was picked, the agent asked something new, or the agent
   *  said it is done / the question no longer stands. Absent = still open. */
  closed?: 'answer' | 'superseded' | 'resolved'
  /** When it closed: the time of the message that closed it. */
  closedAt?: number
}

/**
 * A message that asks the agent something back ("what are the 27 columns?") rather than answering
 * it: a question mark anywhere, or it opens with a question word. It is talk around the agent's
 * question, so the question stays open. Anything else the person writes in the agent's chat is an
 * answer in their own words (2026-12-04: #101 "What is the reply to Anne Cullen about?" sat in
 * Needs you for a week after "no sorry for Caroline…", and "all good forget it" did not close it).
 */
export function isQuestionBack(text: string): boolean {
  const t = text.replace(/```[\s\S]*?```/g, ' ').trim()
  if (!t) return true
  if (t.includes('?')) return true
  return (
    /^(?:what|why|how|which|who|whom|whose|when|where|explain|show me|tell me|list|remind me)\b/i.test(t) ||
    // "will we spam advertisers with this or bundle it" has no question mark but asks.
    /^(?:will|would|should|do|does|did|is|are|was|were|has|have|can|could)\s+(?:we|it|the|this|that|there|they)\b/i.test(
      t
    )
  )
}

/**
 * The person's words in a message the Conductor routed to an agent, when it carries them: "The
 * person: \"Update both\"", "Pung: \"…\"", "The person, in answer to your question: \"…\"", a
 * brief that opens "The person's own words (verbatim)". The quoted words (or the whole message
 * when nothing is quoted), else null: the Conductor speaking for itself.
 */
export function personWordsIn(text: string): string | null {
  const t = text.trim()
  if (/^the person'?s own words\b/i.test(t)) return t
  const m =
    /^(?:the person|pung|the owner|the user|user)\b[^\n"“]{0,80}?(?:[:,]\s*|\s)["“]([\s\S]*?)["”](?=\s|[.,;:!?)]|$)/i.exec(
      t
    )
  return m ? m[1].trim() || t : null
}

/**
 * Every ask block in a chat and whether it is still open. A pick, a newer ask, the agent closing
 * it, or ANY message the person wrote in the chat after it closes it (2026-12-11; a question back
 * included: the agent re-asks with a new ask block if it still needs the choice).
 */
export function askThread(rows: ThreadRow[]): ThreadAsk[] {
  const out: ThreadAsk[] = []
  let open: ThreadAsk | null = null
  // The person (or Main) wrote to it since the open ask.
  let heard = false
  for (const r of rows) {
    if (r.kind === 'assistant') {
      const spec = r.text.includes('```ask') ? extractAsk(r.text) : null
      if (spec) {
        if (open) {
          open.closed = 'superseded'
          open.closedAt = r.at
        }
        open = { spec, at: r.at, text: r.text }
        heard = false
        out.push(open)
      } else if (open && (resolvesAsk(r.text) || (heard && movedOn(r.text)))) {
        open.closed = 'resolved'
        open.closedAt = r.at
        open = null
      }
    } else if (open && r.conductor && !personWordsIn(r.text)) {
      // The Conductor writing to the agent on its own account (a side task, a correction, a
      // review) is not the person taking the question up: only a message that PICKS its options
      // closes it. 2026-12-21, #590: the Conductor's "two things in your shots to fix" closed
      // "Update them too?" and the person's relayed copy read "No longer open: #590 moved on"
      // while #590's card still asked it. The Conductor passing on the person's own words
      // ("The person: \"…\"") is the person, below.
      const picked = optionPick(r.text, open.spec)
      if (picked.length) {
        open.answerText = r.text.trim()
        open.closed = 'answer'
        open.closedAt = r.at
        open = null
      }
    } else if (open && !r.notice) {
      heard = true
      const said = r.conductor ? (personWordsIn(r.text) ?? r.text) : r.text
      const picked = optionPick(said, open.spec)
      if (picked.length) {
        open.answerText = r.text.trim()
        open.closed = 'answer'
        open.closedAt = r.at
        open = null
      } else {
        // Anything else the person typed into the agent's chat takes the question up (2026-12-11,
        // #293: "i answered it by typing and its still there"). Their words, a "forget it" and a
        // question back alike: the agent has read them and answers or asks again, and a new ask
        // block replaces this one. No `answerText`: it is not a pick, so a relayed copy reads
        // "gone", never a made-up choice.
        open.closed = 'resolved'
        open.closedAt = r.at
        open = null
      }
    }
  }
  return out
}

/** What happened to a question. `set aside` is "Not now": nothing was sent, it may still be answered. */
export interface AskRecord {
  /** Until when this answer may be given to its agent again (`receiptFor`); absent = never. */
  until?: number
  /** How often the agent asked it again and was given this answer. */
  handed?: number
  /** When the agent asked the question this answer was last given to: that asking is settled, no later one is. */
  handedFor?: number
  /** The labels picked, or the person's own words. */
  choice?: string[]
  /** Put aside with "Not now". */
  aside?: true
  at: number
  /** Where it was answered: shown as "on its card" etc. */
  via?: AskVia
  /** The question, short: what Main's state block names. */
  q?: string
  /** For `via: 'auto'`: why the Conductor answered (the person's saved decision it relied on). */
  why?: string
}

/** `auto`: the Conductor answered by itself from a saved decision of the person (never a click). */
export type AskVia = 'card' | 'chat' | 'conductor' | 'phone' | 'auto'

/** What one copy of a question shows. */
export type AskView =
  | { state: 'open'; agent?: AgentRef }
  | { state: 'answered'; choice: string[]; via?: AskVia | 'agent'; why?: string; agent?: AgentRef }
  | { state: 'aside'; agent?: AgentRef }
  /** The agent moved on without an answer from the person (a new message, closed). */
  | { state: 'gone'; agent?: AgentRef }

export interface AgentRef {
  chatId: string
  ticket: number | null
  title: string
}

/** The agent's question as main sees it now, for a relayed copy. */
export interface SourceNow {
  agent: AgentRef
  /** When the agent asked it. */
  at: number
  /** Still the agent's open question (its latest words, nobody answered). */
  open: boolean
  /** The first message the agent got after asking it, when there is one. */
  answerText?: string
  /** The agent is closed. */
  closed?: boolean
}

/** Whether a record answers a question asked at `from`: given after it, or already handed to the agent for that asking. */
export function recordCovers(r: AskRecord, from: number | null): boolean {
  if (from == null || r.at >= from - 2_000) return true
  return !r.aside && r.handedFor != null && from <= r.handedFor
}

/** An answer that only puts it off is no answer to the question asked again. */
const PUTS_OFF = /\b(?:not (?:yet|now)|later|wait|hold|postpone|tomorrow|skip for now)\b/i
/** Asks what the person prefers. Anything else ("Go ahead?", "Turn it on?", "Should I …?") is a go. */
const PREFERENCE = /^\s*(?:which|what|how|where)\b/i
/** Something is done to the world, in words `askRisk` has no class for. */
const ACTS =
  /\b(?:go ahead|proceed|run(?:s|ning)?|execut\w*|script\w*|start\w*|stop\w*|cancel\w*|abort\w*|restart\w*|rest(?:ore|oring)\w*|turn\w*|switch\w*|enabl\w*|disabl\w*|activat\w*|transfer\w*|sent|order\w*|book\w*|sign\w*|shar(?:e|es|ed|ing)|invit\w*|upload\w*|replac\w*|renam\w*|mov(?:e|es|ed|ing)|rm|bank|money|eur|usd|live|everyone|all users)\b|[€$£]/i
/** An answer is given to its agent again this long after it was made, and no longer. */
export const ANSWER_HOLDS_MS = 2 * 3600_000

/**
 * Whether an answer may be given to its agent again when it asks the very same scoped question, and until
 * when: null never. Only a preference the person picked from the options. A go is used once (`risk`, or any
 * word that may mean one): asked again, the person is asked again. When unsure it is a go: one question too
 * many is better than one go too many.
 */
export function receiptFor(spec: ChoiceSpec, choice: string[], risk: boolean, now: number): { until: number } | null {
  if (!spec.scope || risk || !PREFERENCE.test(spec.question ?? '')) return null
  const labels = spec.options.map((o) => o.label)
  if (!choice.length || !choice.every((c) => labels.includes(c) && !PUTS_OFF.test(c))) return null
  const words = [spec.question, spec.scope, spec.next, ...spec.options.flatMap((o) => [o.label, o.hint])].join('\n')
  return ACTS.test(words) ? null : { until: now + ANSWER_HOLDS_MS }
}

/**
 * What a copy shows, from (1) its own record, (2) the record of the agent's question it relays,
 * (3) the agent's chat itself, and (4) for an ask in its own chat, the message that came after it.
 * A record older than the ask itself belongs to an earlier, identical question and is ignored.
 */
export function askView(args: {
  spec: ChoiceSpec
  /** When this copy was written; null when unknown. */
  at: number | null
  own?: AskRecord
  source?: SourceNow
  sourceRecord?: AskRecord
  /** For an unlinked ask: the first message after it in its own chat. */
  nextText?: string
}): AskView {
  const { spec, at, own, source, sourceRecord, nextText } = args
  const agent = source?.agent
  const fresh = (r: AskRecord | undefined, from: number | null): r is AskRecord =>
    !!r && recordCovers(r, from)
  const told = (r: AskRecord): AskView =>
    r.aside
      ? { state: 'aside', ...(agent ? { agent } : {}) }
      : {
          state: 'answered',
          choice: r.choice ?? [],
          via: r.via,
          ...(r.why ? { why: r.why } : {}),
          ...(agent ? { agent } : {})
        }
  // An answer beats "set aside" wherever each was made.
  const recs = [
    fresh(own, at) ? own : undefined,
    source && fresh(sourceRecord, source.at) ? sourceRecord : undefined
  ].filter((r): r is AskRecord => !!r)
  const answered = recs.find((r) => !r.aside)
  if (answered) return told(answered)
  if (source) {
    if (!source.open) {
      // Answered only by a message that PICKED its options; anything else closed it otherwise.
      const picked = source.answerText != null ? choiceIn(source.answerText, spec) : []
      if (picked.length) return { state: 'answered', choice: picked, via: 'agent', agent }
      return { state: 'gone', agent }
    }
    if (recs.length) return told(recs[0])
    return { state: 'open', agent }
  }
  if (recs.length) return told(recs[0])
  if (nextText != null) {
    // The iOS rule: a message after it that IS one of its options (or several, "A, B") answers it;
    // words of the person's own do not.
    const picked = choiceIn(nextText, spec)
    if (picked.length && norm(nextText) === norm(picked.join(', ')))
      return { state: 'answered', choice: picked, via: 'chat' }
  }
  return { state: 'open' }
}

/** The no-double-answer rule: only an open (or set-aside) question takes an answer. */
export function mayAnswer(view: AskView): boolean {
  return view.state === 'open' || view.state === 'aside'
}

/** The line under a settled question. */
export function settledLine(view: AskView): string {
  const who = view.agent
    ? view.agent.ticket != null
      ? `#${view.agent.ticket}`
      : view.agent.title || 'the agent'
    : ''
  if (view.state === 'answered' && view.via === 'auto') {
    // Answered by the Conductor, not by a click: say so, with the reason, so it can be corrected.
    const base = view.choice.length ? `Answered by the Conductor: ${view.choice.join(', ')}` : 'Answered by the Conductor'
    return view.why ? `${base}, because ${view.why}` : base
  }
  if (view.state === 'answered') {
    const where =
      view.via === 'card'
        ? ' on its card'
        : view.via === 'phone'
          ? ' on your phone'
          : view.via === 'conductor'
            ? ' in the Conductor'
            : view.via === 'agent' && who
              ? `, sent to ${who}`
              : ''
    if (view.choice.length) return `You chose: ${view.choice.join(', ')}${where}`
    return who ? `Answered in ${who}'s chat` : 'Answered'
  }
  if (view.state === 'aside') return 'Set aside with Not now: nothing was sent'
  if (view.state === 'gone') return who ? `No longer open: ${who} moved on` : 'No longer open'
  return ''
}

/** What an agent is told when it asks again what the person answered for this exact scope. */
export function answeredBeforeText(spec: ChoiceSpec, r: AskRecord): string {
  const said = (r.choice ?? []).map((c) => `"${c}"`).join(', ')
  return (
    `[Superagent] You asked this before and the person answered it: "${(spec.question ?? '').trim()}" → ${said} ` +
    `(${new Date(r.at).toISOString()}). It answers that question and nothing else: it is no go for a release, a deploy, a merge, a deletion or anything else that needs one. ` +
    'Do not ask it again. If anything in the scope changed, ask with a new scope that says so.'
  )
}
