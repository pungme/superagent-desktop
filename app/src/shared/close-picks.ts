/**
 * The person tapped "Close anyway" on a question that names agents: that is their go for exactly
 * those agents (2026-12-25, supercut: "Close all ten old reviews (#262, … #281)?" was answered twice
 * with "Close anyway" and all ten closes were refused both times. The go was looked for in the words of
 * the answer alone, and "Close anyway" has neither an agent nor an "it" in it). The answer is read
 * together with the question it answers. Pure: main hands in Main's messages.
 */
import { extractAsk, type ChoiceSpec } from './ask-block'
import { optionPick } from './ask-link'
import { CLOSE_ASK_WINDOW_MS, takesCloseBack } from './conductor-close'

export interface CloseRow {
  /** `ask`: a message of Main's. `person`: the person's own words or tap, never a notice. */
  from: 'main' | 'person'
  text: string
  at: number
  /** The message the person quoted, when they replied to an earlier one. */
  replyTo?: string
}

export interface ClosePick {
  at: number
  /** The agents (their numbers) the question named; empty when it named none. */
  agents: Set<number>
  /** The person's message, to tell it from their other words. */
  text: string
}

const NUM = String.raw`#\d{1,6}`
const TO = String.raw`\s*(?:-|–|—|\bto\b|\bthrough\b)\s*`
const ONE = String.raw`\(?${NUM}(?:${TO}#?\d{1,6})?\)?`
const LIST = String.raw`${ONE}(?:\s*(?:,\s*(?:and\s+|or\s+)?|&\s*|and\s+|or\s+)${ONE})*`
/** Agents a question says stay open ("except #270", "keep #270", "#270 stays"): never closed by its answer. */
const STAY = [
  new RegExp(String.raw`\b(?:except|apart from|besides|other than|not|without|leave|leaving|keep|keeping)\s+(?:for\s+)?${LIST}(?!['’]s)`, 'gi'),
  new RegExp(String.raw`${LIST}\s+(?:stays?|remains?|is kept|are kept)\b`, 'gi')
]
/** Agents it only mentions ("the review of #265", "replaced by #281"): that mention asks nothing. */
const MENTION = new RegExp(
  String.raw`\b(?:by|from|until|after|before|since|behind|into|with|than|(?:review(?:er|ers|s)?|work|fix|fixes|copy|branch|commits?|part)\s+(?:of|for|on))\s+${LIST}`,
  'gi'
)
/** A range wider than this is not a list of agents anybody read. */
const RANGE_MAX = 60

/** The agents a question (or an option) asks to close: "#262, #263 and #270 to #275". */
export function agentsToClose(text: string): Set<number> {
  const out = numbersIn(text.replace(MENTION, ' ; '))
  // Named once as staying is enough to stay, wherever else it is named.
  for (const re of STAY) for (const m of text.matchAll(re)) for (const n of numbersIn(m[0])) out.delete(n)
  return out
}

function numbersIn(text: string): Set<number> {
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
  return out
}

/** "Close anyway", "Close it", "Close all ten". Not "Merge and close", not "Close and discard". */
const closes = (label: string): boolean =>
  /^\W*(?:yes,?\s+)?close\b/i.test(label) && !/\b(?:merge|land|discard|throw|delete|remove|not|none|keep (?:it|them) open)\b/i.test(label)

const flat = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/** The question a message answers: the one it quotes, else the last one that has the option. */
function askOf(row: CloseRow, asks: { spec: ChoiceSpec; text: string }[], said: string): ChoiceSpec | null {
  const fits = asks.filter((a) => optionPick(said, a.spec).length)
  if (!row.replyTo?.trim()) return fits[fits.length - 1]?.spec ?? null
  const quote = flat(row.replyTo).slice(0, 80)
  return fits.reverse().find((a) => quote && (flat(a.text).includes(quote) || flat(a.spec.question ?? '').startsWith(quote)))?.spec ?? null
}

/** Every "Close…" the person tapped in the last half hour that still stands, newest last. */
export function closePicks(rows: CloseRow[], now: number): ClosePick[] {
  const asks: { spec: ChoiceSpec; text: string }[] = []
  let picks: ClosePick[] = []
  for (const r of rows) {
    if (r.from === 'main') {
      const spec = r.text.includes('```ask') ? extractAsk(r.text) : null
      if (spec) asks.push({ spec, text: r.text })
      continue
    }
    const said = r.text
      .split('\n')
      .filter((l) => !/^\s*>/.test(l))
      .join('\n')
      .trim()
    if (!said) continue
    const spec = askOf(r, asks, said)
    if (!spec) {
      // Their own words: only "don't close…" / "keep them open" takes a tap back, a question does not.
      if (takesCloseBack(said)) picks = []
      continue
    }
    const chosen = spec.options.filter((o) => optionPick(said, spec).includes(o.label))
    const asked = agentsToClose(spec.question ?? '')
    const yes = chosen.filter((o) => closes(o.label))
    const others = chosen.filter((o) => !closes(o.label))
    if (!yes.length || others.some((o) => /\b(?:keep|leave|not|none)\b/i.test(o.label))) {
      // Another answer about these agents ("Keep them open") replaces the earlier one.
      const about = new Set([...asked, ...spec.options.flatMap((o) => [...agentsToClose(o.label)])])
      for (const p of picks) for (const n of about) p.agents.delete(n)
      continue
    }
    // An option that names agents closes those, not everything in the question. Picked beside another
    // thing ("Close anyway, Release to TestFlight") it still counts, but not for agents that one names.
    const own = yes.flatMap((o) => [...agentsToClose(o.label)])
    const agents = new Set(own.length ? own : asked)
    for (const o of others) for (const n of agentsToClose(o.label)) agents.delete(n)
    picks.push({ at: r.at, text: r.text, agents })
  }
  return picks.filter((p) => now - p.at <= CLOSE_ASK_WINDOW_MS)
}
