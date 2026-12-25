/**
 * The person tapped "Close anyway" on a question about closing agents: that is their go for exactly
 * those agents (2026-12-25, supercut: ten closes refused twice after that tap, because only the words of
 * the answer were read). Which agents: the ones the tool that built the question wrote down
 * (`CloseAskRecord`), never numbers picked out of prose. A question the Conductor worded itself has no
 * record; then only a plain "Close #1, #2?" counts, and anything unclear is no go at all: the close is
 * refused as before and the tool hands over a question that is recorded. (The first version took every
 * number in the question and any "Close…" label; "#5 is still working. Close #4?" closed #5 too.)
 *
 * Which agents is one thing, what they hold another: only a recorded question says what the person was
 * TOLD each one holds (`told`). The close tool lets a tap pass over unsaved or unmerged work only for that.
 */
import { extractAsk, type ChoiceSpec } from './ask-block'
import { optionPick } from './ask-link'
import { CLOSE_ASK_WINDOW_MS, takesCloseBack } from './conductor-close'

export interface CloseRow {
  /** `main`: a message of Main's. `person`: the person's own words or tap, never a notice. */
  from: 'main' | 'person'
  text: string
  at: number
  /** The message the person quoted, when they replied to an earlier one. */
  replyTo?: string
}

/** A close question as the tool built it: these agents and no others. */
export interface CloseAskRecord {
  question: string
  /** The part that says who and what they hold. A posted question that carries it told the person. */
  core?: string
  /** What the person was told each agent holds ("unsaved", "unmerged", …), by its number. */
  told?: Record<number, string[]>
  /** The one option that closes. */
  yes: string
  agents: number[]
  at: number
}

export interface CloseFactsOf {
  records?: CloseAskRecord[]
  /** The click kept for this question (the ask ledger): tells two questions with the same button apart. */
  clicked?: (spec: ChoiceSpec) => { at: number; choice?: string[]; via?: string } | undefined
}

export interface ClosePick {
  at: number
  agents: Set<number>
  /** For agents of a recorded question: what the person was told they hold, and when that was looked up. */
  told: Map<number, { kinds: string[]; at: number }>
}

export interface CloseTaps {
  /** The taps that still stand, newest last, with the agents each one closes. */
  picks: ClosePick[]
  /** When the person answered ANY question by a tap: such a message never counts as words of its own. */
  taps: Set<number>
}

const TO = String.raw`\s*(?:-|–|—|\bto\b|\bthrough\b)\s*`
/** "#262", "(#142)", "WD-299 (#142)", "#278 to #282". */
const ONE = String.raw`(?:[A-Z][A-Z0-9]{1,9}-\d+\s*)?\(?#\d{1,6}(?:${TO}#?\d{1,6})?\)?`
const LIST = String.raw`\(?${ONE}(?:\s*(?:,\s*(?:and\s+)?|&\s*|and\s+)${ONE})*\)?`
const COUNT = String.raw`\d{1,3}|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve`
const NOUN = String.raw`(?:(?:old|finished|done|stopped|open)\s+)*(?:reviews?|reviewers?|agents?|sessions?|ones)`
/** What may stand between "Close" and the numbers. Anything else ("Close the review of #265?") is unclear. */
const LEAD = String.raw`(?:(?:all(?:\s+of)?|both(?:\s+of)?|the|these|those|its|${COUNT})\s+)*(?:${NOUN}\s*:?\s*)?`
/** What may follow them: nothing, "anyway", or another job that names no agent ("and release what's on main"). */
const TAIL = String.raw`(?:\s+(?:anyway|now))?(?:,?\s+and\s+(?:release|push|ship|land|merge|publish|build)\b[^#?]*)?`
const CLAUSE = new RegExp(String.raw`^(?:ok(?:ay)? to |shall i |should i |can i |may i )?close\s+${LEAD}(${LIST})${TAIL}\s*\?$`, 'i')

/** Words that turn a close around, put it off, or make an exception. Near a close they mean "unclear". */
const UNCLEAR =
  /\b(?:except|unless|apart|besides|other than|but|not|no|none|nothing|never|don'?t|only|just|keep|leave|hold|wait|later|after|before|when|once|until|if|first|last|second|former|latter|others?|rest|remain(?:s|ing)?|still|instead|open|some|one of)\b/i
/** The same for the text around the clause and an option's hint, where "stay for now" and "later" are said of folders. */
const EXCEPTS =
  /\b(?:except|unless|apart|besides|other than|only|keep|leave|hold|wait|first|last|second|former|latter|others|the other|rest|still|instead|open|one of)\b/i

/** A range wider than this is not a list of agents anybody read. */
const RANGE_MAX = 60
function numbersIn(text: string): number[] {
  const out = new Set<number>()
  for (const m of text.matchAll(new RegExp(String.raw`#(\d{1,6})(?:${TO}(#?)(\d{1,6}))?`, 'gi'))) {
    const a = Number(m[1])
    const b = m[3] ? Number(m[3]) : a
    if (b > a && b - a <= RANGE_MAX) for (let n = a; n <= b; n++) out.add(n)
    else {
      out.add(a)
      if (m[2]) out.add(b)
    }
  }
  return [...out]
}

/** The agents a worded question plainly asks to close, or none when any part of it is unclear. */
export function askedToClose(question: string): number[] {
  const parts = question
    .split(/(?<=[.!?;])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean)
  const asks = parts.filter((s) => /\bclose\b/i.test(s) && s.endsWith('?'))
  if (asks.length !== 1) return []
  const m = CLAUSE.exec(asks[0])
  if (!m) return []
  const agents = numbersIn(m[1])
  const rest = parts.filter((s) => s !== asks[0]).join(' ')
  // One of them mentioned again, or an exception without a number ("the last one stays open").
  if (numbersIn(rest).some((n) => agents.includes(n))) return []
  const unnamed = parts.filter((s) => s !== asks[0] && !s.includes('#')).join(' ')
  return EXCEPTS.test(unnamed) ? [] : agents
}

const COUNTS = ['', '', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve']
const LABEL_NUMBERS = new RegExp(String.raw`^close\s+(${LIST})(?:\s+(?:anyway|now|only))?$`, 'i')
const LABEL_COUNT = new RegExp(String.raw`^close\s+(?:all\s+|the\s+|these\s+|all\s+of\s+the\s+)?(${COUNT})(?:\s+${NOUN})?(?:\s+(?:anyway|now))?$`, 'i')

/** The agents a tapped option closes, given the ones its question asks about. Only known words count. */
export function closedBy(option: { label: string; hint?: string }, asked: number[]): number[] {
  const label = option.label
    .trim()
    .replace(/[.!]+$/, '')
    .replace(/^yes,?\s+/i, '')
    .replace(/\s+/g, ' ')
  const own = LABEL_NUMBERS.exec(label)
  const agents = own ? numbersIn(own[1]) : asked
  if (!own) {
    const count = LABEL_COUNT.exec(label)?.[1].toLowerCase()
    const n = count ? (COUNTS.indexOf(count) > 0 ? COUNTS.indexOf(count) : Number(count)) : null
    const ok =
      n != null
        ? n === asked.length
        : /^close it(?: anyway| now)?$/i.test(label)
          ? asked.length === 1
          : /^close both(?: of them)?(?: anyway| now)?$/i.test(label)
            ? asked.length === 2
            : /^close (?:anyway|now|(?:them|all|them all|all of them)(?: anyway| now)?)$/i.test(label)
    if (!ok) return []
  }
  const hint = option.hint ?? ''
  if (EXCEPTS.test(hint) || numbersIn(hint).some((x) => !agents.includes(x))) return []
  return agents
}

/** A second button that may be tapped beside "Close anyway" without making it unclear. */
const OTHER_JOB = /^(?:release|merge|push|ship|land|build|publish|deploy|run|start|test)\b/i
const flat = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}#]+/gu, ' ').trim()

/** The records a posted question is: word for word, or carrying the part that says who and what. */
function recordsOf(question: string, at: number, records: CloseAskRecord[]): CloseAskRecord[] {
  const q = ` ${flat(question)} `
  // The newest look the question can stand on: one built after it was posted is not what it said.
  const before = records.filter((r) => r.at <= at + 5_000).reverse()
  const seen = new Set<string>()
  return before.filter((r) => {
    const part = flat(r.core ?? r.question)
    if (!part || seen.has(part) || !q.includes(` ${part} `)) return false
    seen.add(part)
    return true
  })
}

function grantOf(
  ask: { spec: ChoiceSpec; at: number },
  chosen: ChoiceSpec['options'],
  records: CloseAskRecord[]
): Pick<ClosePick, 'agents' | 'told'> {
  const none = { agents: new Set<number>(), told: new Map() }
  const recs = recordsOf(ask.spec.question ?? '', ask.at, records)
  const asked = recs.length ? [...new Set(recs.flatMap((r) => r.agents))] : askedToClose(ask.spec.question ?? '')
  const closes = (o: { label: string; hint?: string }): number[] =>
    recs.some((r) => flat(o.label) === flat(r.yes)) ? asked : closedBy(o, asked).filter((n) => asked.includes(n) || !recs.length)
  const yes = chosen.filter((o) => closes(o).length)
  const others = chosen.filter((o) => !yes.includes(o))
  if (others.some((o) => !OTHER_JOB.test(o.label.trim()) || UNCLEAR.test(o.label) || /\bclos/i.test(o.label))) return none
  const elsewhere = others.flatMap((o) => numbersIn(`${o.label} ${o.hint ?? ''}`))
  const agents = new Set(yes.flatMap(closes).filter((n) => !elsewhere.includes(n)))
  const told: ClosePick['told'] = new Map()
  for (const r of recs)
    for (const n of r.agents)
      if (agents.has(n) && r.told?.[n] && !told.has(n)) told.set(n, { kinds: r.told[n], at: r.at })
  return { agents, told }
}

/** Every close the person tapped in the last half hour, read with the question each tap answers. */
export function closeTaps(rows: CloseRow[], now: number, facts: CloseFactsOf = {}): CloseTaps {
  const asks: { spec: ChoiceSpec; text: string; at: number }[] = []
  const used = new Set<string>()
  const taps = new Set<number>()
  let picks: CloseTaps['picks'] = []

  /** The question a tap answers: the quoted one, else the one whose click was kept, else the last one. */
  const askOf = (row: CloseRow, said: string): { spec: ChoiceSpec; at: number; auto?: boolean } | null => {
    const fits = asks.filter((a) => a.at <= row.at && optionPick(said, a.spec).length)
    if (row.replyTo?.trim()) {
      const quote = flat(row.replyTo).slice(0, 80).trim()
      const hits = fits.filter((a) => quote && (flat(a.text).includes(quote) || flat(a.spec.question ?? '').startsWith(quote)))
      const one = new Set(hits.map((a) => flat(a.spec.question ?? '')))
      return one.size === 1 ? hits[hits.length - 1] : null
    }
    const kept = fits
      .map((a) => ({ a, c: facts.clicked?.(a.spec) }))
      .filter(
        ({ a, c }) =>
          c &&
          c.at >= a.at - 5_000 &&
          c.at <= row.at + 5_000 &&
          row.at - c.at <= CLOSE_ASK_WINDOW_MS &&
          flat((c.choice ?? []).join(', ')) === flat(said) &&
          !used.has(`${c.at} ${flat(a.spec.question ?? '')}`)
      )
      .sort((x, y) => x.c!.at - y.c!.at)
      .pop()
    if (kept) {
      used.add(`${kept.c!.at} ${flat(kept.a.spec.question ?? '')}`)
      return { spec: kept.a.spec, at: kept.a.at, auto: kept.c!.via === 'auto' }
    }
    return fits[fits.length - 1] ?? null
  }

  for (const r of rows) {
    if (r.from === 'main') {
      const spec = r.text.includes('```ask') ? extractAsk(r.text) : null
      if (spec) asks.push({ spec, text: r.text, at: r.at })
      continue
    }
    const said = r.text
      .split('\n')
      .filter((l) => !/^\s*>/.test(l))
      .join('\n')
      .trim()
    if (!said) continue
    const isTap = asks.some((a) => optionPick(said, a.spec).length)
    if (isTap) taps.add(r.at)
    const ask = isTap ? askOf(r, said) : null
    if (!ask) {
      // Their own words: only "don't close…" / "keep them open" takes a tap back, a question does not.
      if (takesCloseBack(said)) picks = []
      continue
    }
    if (ask.auto) continue
    const labels = optionPick(said, ask.spec)
    const grant = grantOf(ask, ask.spec.options.filter((o) => labels.includes(o.label)), facts.records ?? [])
    if (grant.agents.size) {
      picks.push({ at: r.at, ...grant })
      continue
    }
    // Another answer about closing ("Keep them open", "Close later"): an earlier go for these is over.
    const words = [ask.spec.question ?? '', ...ask.spec.options.map((o) => o.label)].join(' ')
    if (!/\bclos/i.test(words)) continue
    const about = numbersIn(words)
    if (!about.length) picks = []
    for (const p of picks) for (const n of about) p.agents.delete(n)
  }
  picks = picks.filter((p) => p.agents.size && now - p.at <= CLOSE_ASK_WINDOW_MS)
  return { picks, taps }
}

/**
 * Typed words, not a tap: do they leave this agent out? "close #228" is no go for #300, and "close the
 * others, keep #5" none for #5. Words that name no agent are read as before.
 */
export function wordsLeaveOut(text: string, ticket: number | null): boolean {
  const named = numbersIn(text)
  if (!named.length) return false
  if (ticket == null || !named.includes(ticket)) return true
  const stays = new RegExp(String.raw`\b(?:except|unless|apart from|besides|but|not|without|keep|leave|other than)\b[^.;?\n]*?${LIST}`, 'gi')
  return [...text.matchAll(stays)].some((m) => numbersIn(m[0]).includes(ticket))
}
