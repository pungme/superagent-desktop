/**
 * Did the person ask for exactly this change? (2026-12-27: "275 is slow" had been enough to rename #275 over
 * the title they gave it, because a mention counted as permission.)
 *
 * Their words count only as an order that names the agent, the field and the value, in one sentence:
 * "rename #275 to Playhead after an edit", "mark WD-299 as waiting". A mention, a report, a question, a
 * condition ("when the build is through, …"), a refusal, or an order about another agent is none. What the
 * grammar below does not know is no order: the person is asked instead. Pure.
 */
import { CLOSE_ASK_WINDOW_MS } from './conductor-close'

export interface SaidMessage {
  text: string
  ts: number
}
export interface AskedAgent {
  ticket: number | null
  key?: string
  title: string
}
/** The settings a person may have made themselves, and so the only ones their words are read for. */
export type AskedField = 'title' | 'state' | 'auto_continue'

const T = '\u0001' // this agent
const O = '\u0002' // another one
const V = '\u0003' // the value asked for

const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const flat = (s: string): string => s.replace(/[“”„]/g, '"').replace(/[‘’]/g, "'")
/** Any run of blanks in one line. */
const loose = (s: string): string => esc(flat(s).trim()).replace(/\s+/g, '[ \\t]+')
const REF_WORD = '(?:the[ \\t]+)?(?:(?:agent|session|ticket|card)[ \\t]+)?'

/** The message with this agent, every other agent and the value as single signs. */
function signs(text: string, a: AskedAgent, value?: string): string {
  let t = flat(text)
  // The value first: a title may hold a number, a full stop or the word "when".
  if (value) t = t.replace(new RegExp(`(["']?)(?<![\\w-])${loose(value)}(?![\\w-])\\1`, 'gi'), V)
  if (a.key) t = t.replace(new RegExp(`${REF_WORD}(?<![\\w-])${esc(a.key)}(?![\\w-])`, 'gi'), T)
  if (a.title.trim().includes(' '))
    t = t.replace(
      new RegExp(`${REF_WORD}(["']?)(?<![\\w-])${loose(a.title)}(?![\\w-])\\1`, 'gi'),
      T
    )
  if (a.ticket != null)
    t = t.replace(new RegExp(`${REF_WORD}(?<![\\w.#-])#?${a.ticket}(?![\\w%-]|[.,]\\d)`, 'gi'), T)
  t = t.replace(
    new RegExp(
      `${REF_WORD}(?:(?<![\\w-])[A-Z][A-Z0-9]+-\\d+|(?<!\\w)#\\d+|(?<![\\w.#-])\\d{3,}(?![\\w%-]|[.,]\\d))`,
      'gi'
    ),
    O
  )
  // "#275 and #276": both are meant.
  return t.replace(
    new RegExp(
      `[${T}${O}](?:(?:[ \\t]*,[ \\t]*|[ \\t]+(?:and|&)[ \\t]+|[ \\t]*,[ \\t]*and[ \\t]+)[${T}${O}])+`,
      'g'
    ),
    (m) => (m.includes(T) ? T : O)
  )
}

const sentences = (t: string): string[] => t.match(/[^.!?;\n]+[.!?;\n]*/g) ?? []

/** Not an order as it stands: a condition, a refusal, a question. */
const UNSURE =
  /\?|\b(?:if|when|whenever|once|unless|until|till|after|before|as soon as|while|not|never|no|none|don'?t|doesn'?t|didn'?t|won'?t|shouldn'?t|can'?t|cannot|without|stop|instead|maybe|perhaps|might|would|should|why|what|who|how|was|were|had)\b/i

const LEAD =
  "(?:(?:please|pls|plz|ok|okay|yes|yeah|yep|now|then|so|and|also|just|hey|conductor|can you|could you|you can|u can|go ahead and|i want you to|let'?s)[ \\t,]+)*"
const TAIL = '(?:[ \\t,]+(?:please|pls|plz|now|again|for now|thanks|thank you|thx))*'
/** Where an order starts: the sentence itself, or "and" / "then" after another order ("they said … and …" is none). */
const START = `^[ \\t]*(?:[-*•][ \\t]*)?${LEAD}(?:(?:rename|mark|move|put|set|change|switch|turn|keep|close|pin)\\b[^":]*?\\b(?:and|then)[ \\t]+${LEAD})?`
const order = (body: string): RegExp =>
  new RegExp(`${START}(?:${body})${TAIL}[ \\t]*(?=$|[.!;\\n,]|\\band\\b|\\bthen\\b)`, 'i')
const s = '[ \\t]+'
const SET = '(?:set|change|switch|make|update|put)'

const STATE_WORDS: Record<string, string> = {
  done: '(?:done|finished)',
  later: 'later',
  waiting: 'waiting',
  'needs-you': 'needs[ -](?:you|me)',
  idle: 'idle'
}

function orders(field: AskedField, value: unknown): RegExp[] {
  if (field === 'title')
    return [
      order(`(?:rename|retitle|title|call|name)${s}${T}(?:${s}(?:to|as|into))?:?[ \\t]*${V}`),
      order(
        `${SET}${s}(?:the${s})?(?:title|name)${s}(?:of|on|for)${s}${T}${s}(?:to|as):?[ \\t]*${V}`
      ),
      order(`(?:${SET}${s})${T}(?:'s)?${s}(?:title|name)${s}(?:to|as):?[ \\t]*${V}`)
    ]
  if (field === 'state') {
    const w = STATE_WORDS[String(value)]
    if (!w) return []
    return [
      order(
        `(?:mark|move|put|set|change|switch)${s}${T}(?:${s}back)?(?:${s}(?:to|as|in|into|on|under)(?:${s}the)?)?${s}["']?${w}["']?(?:${s}(?:state|group|section))?`
      ),
      order(
        `${SET}${s}(?:the${s})?state${s}(?:of|on|for)${s}${T}${s}(?:back${s})?to${s}["']?${w}["']?`
      ),
      order(`${SET}${s}${T}(?:'s)?${s}state${s}(?:back${s})?to${s}["']?${w}["']?`)
    ]
  }
  if (value !== true) return []
  const it = '(?:auto[ -]?continue|keep(?:ing)?(?:[ \\t]+it)?[ -]going)'
  const on = '(?:turn|switch|set|put)'
  return [
    order(`${on}${s}(?:the${s})?${it}${s}(?:back${s})?on(?:${s}again)?${s}(?:for|on)${s}${T}`),
    order(`${on}${s}(?:back${s})?on${s}(?:the${s})?${it}${s}(?:again${s})?(?:for|on)${s}${T}`),
    order(`${on}${s}${T}(?:'s)?${s}${it}${s}(?:back${s})?(?:on|to${s}(?:on|true))`),
    order(`keep${s}${T}${s}going`),
    order(
      `let${s}${T}${s}(?:keep going|(?:continue|carry on|go on)${s}(?:by itself|on its own|automatically))`
    )
  ]
}

/** Is there a sentence in it that orders this change, as it stands? */
function says(text: string, a: AskedAgent, field: AskedField, value: unknown): boolean {
  const worded = field === 'title' ? String(value) : undefined
  const all = orders(field, value)
  return sentences(signs(text, a, worded)).some(
    (x) => !UNSURE.test(x) && all.some((r) => r.test(x))
  )
}

/** They took it back without naming the agent. */
const BACK =
  /^\s*(?:no\b|nope\b|wait\b|actually\b|forget (?:it|that)|never ?mind|leave (?:it|that|them)|undo\b|don'?t\b|stop\b)/i

const oneLine = (t: string): string => t.toLowerCase().replace(/\s+/g, ' ').trim()

/**
 * The message in which the person ordered exactly this, or null. `quote` is what the Conductor hands in: it has
 * to be their words, and an order both by itself and where it stood (nothing cut off: "if it fails, …"). Whatever
 * they wrote about the agent afterwards comes first: then the earlier order no longer counts.
 */
export function askedFor(
  messages: SaidMessage[],
  quote: string | undefined,
  now: number,
  agent: AskedAgent,
  field: AskedField,
  value: unknown
): SaidMessage | null {
  const q = oneLine(quote ?? '')
  if (q.length < 4 || !says(quote!, agent, field, value)) return null
  const recent = messages
    .filter((m) => now - m.ts <= CLOSE_ASK_WINDOW_MS && m.ts <= now)
    .sort((x, y) => x.ts - y.ts)
  for (let i = recent.length - 1; i >= 0; i--) {
    const m = recent[i]
    if (oneLine(m.text).includes(q) && says(m.text, agent, field, value)) return m
    if (signs(m.text, agent).includes(T) || BACK.test(flat(m.text))) return null
  }
  return null
}

/** The quoted words stand in a message about other agents, and this one is not named there. */
export function saidOfAnother(
  messages: SaidMessage[],
  quote: string | undefined,
  now: number,
  agent: AskedAgent
): boolean {
  const q = oneLine(quote ?? '')
  const from = messages.filter(
    (m) => now - m.ts <= CLOSE_ASK_WINDOW_MS && q && oneLine(m.text).includes(q)
  )
  return (
    from.length > 0 &&
    from.every((m) => ((t) => t.includes(O) && !t.includes(T))(signs(m.text, agent)))
  )
}
