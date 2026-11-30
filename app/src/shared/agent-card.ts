/**
 * What an agent's card in the Conductor says, and what its details add.
 *
 * The card describes the AGENT's own progress: the step it is on, else the latest sentence it
 * wrote, else its saved report line. Nothing the agent RECEIVED (a Conductor send, the person's
 * message, a Superagent notice) is ever its summary: on 2026-11-29 #164's card read "More from the
 * user: 'but cpu is not high right now??' …", the Conductor's own instruction, and its details
 * repeated the same 140 characters. An incoming message shows at most as a muted "New instruction"
 * note, and in full only inside the details, labelled as such.
 *
 * Pure: main builds it from chat events, the renderer draws it, the tests feed real-shaped rows.
 */

/** A chat event as stored (`chat_events`): `data` is the JSON of the wire event. */
export interface CardEvent {
  ts: number
  kind: string
  data: string | Record<string, unknown>
}

export interface AgentLine {
  /** The agent's own words, whole (the card cuts it, the details do not). */
  text: string
  at: number
}

export interface Incoming {
  text: string
  at: number
  /** Superagent's own notice (`[Superagent] …`), not an instruction from Main or the person. */
  notice?: boolean
}

function parse(e: CardEvent): Record<string, unknown> {
  if (typeof e.data !== 'string') return e.data
  try {
    return JSON.parse(e.data) as Record<string, unknown>
  } catch {
    return {}
  }
}
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/**
 * A usage-limit line is where the account stands, not the work (the card has its own chip). Main
 * passes the CLI's own reading (`limitFromEvent`); this is the fallback for the pure callers.
 */
export type IsLimit = (text: string) => boolean
const LIMIT_WORDS = /\b(?:usage limit|hit your limit|limit reached|5-hour limit|weekly limit)\b/i
const defaultLimit: IsLimit = (t) => t.length < 400 && LIMIT_WORDS.test(t)

/**
 * The latest thing the agent itself wrote, and the latest message it received. Events oldest first.
 * Only `assistant` text counts as the agent's words; `user` events are what it was told.
 */
export function readTail(
  events: CardEvent[],
  isLimit: IsLimit = defaultLimit
): { latest?: AgentLine; incoming?: Incoming } {
  let latest: AgentLine | undefined
  let incoming: Incoming | undefined
  for (const e of events) {
    const d = parse(e)
    const kind = str(d.kind) || e.kind
    const text = str(d.text).trim()
    if (!text) continue
    if (kind === 'assistant' && !isLimit(text)) latest = { text, at: e.ts }
    else if (kind === 'user')
      incoming = {
        text,
        at: e.ts,
        ...(d.source === 'superagent' || /^\[Superagent\]/.test(text) ? { notice: true } : {})
      }
  }
  return { latest, incoming }
}

/** The first sentence of a reply, without Markdown: one line on a card. */
export function firstSentence(text: string): string {
  const plain = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\(\s*(?:<[^>]*>|[^)]*)\)/g, ' ')
    .replace(/[`*_>#]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  const first = /^.{20,}?[.!?](?=\s|$)/.exec(plain)?.[0] ?? plain
  return first.length > 200 ? first.slice(0, 197).trimEnd() + '…' : first
}

/**
 * The card's one line, in trust order: the live step (only while it works) → for a working agent the
 * latest sentence it wrote this turn → its saved report line → the latest sentence it ever wrote.
 * Never anything it received.
 */
export function cardLine(s: {
  summary?: string
  latest?: string
  working?: boolean
  step?: string
}): string {
  if (s.working && s.step) return s.step
  if (s.working && s.latest) return s.latest
  return s.summary || s.latest || ''
}

/**
 * A message reached the agent after the last thing it wrote: the card may say "New instruction"
 * (muted), never what it says. A Superagent notice is not an instruction.
 */
export function hasNewInstruction(latest?: AgentLine, incoming?: Incoming): boolean {
  return !!incoming && !incoming.notice && (!latest || incoming.at > latest.at)
}

const KIND_WORD: Record<string, string> = {
  typecheck: 'Typecheck',
  build: 'Build',
  test: 'Tests',
  e2e: 'e2e run',
  install: 'Install',
  xcode: 'Xcode build',
  simboot: 'Simulator boot'
}

/** "4 min", "1 h 5 min", "just now". */
export function ago(ms: number): string {
  const m = Math.floor(Math.max(0, ms) / 60_000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m} min`
  return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`
}

/** How long since `at`, in the same words. */
export function since(at: number, now = Date.now()): string {
  return ago(now - at)
}

/** "Typecheck, waiting for a build slot · 3 ahead · 4 min" (or "· next" when it is first). */
export function slotWords(
  slot: { state: 'running' | 'waiting'; kind: string; ahead: number; since?: number },
  now = Date.now()
): string {
  const what =
    KIND_WORD[slot.kind] ??
    (slot.kind ? slot.kind[0].toUpperCase() + slot.kind.slice(1) : 'A build')
  if (slot.state === 'running')
    return [`${what} running in a build slot`, slot.since ? ago(now - slot.since) : '']
      .filter(Boolean)
      .join(' · ')
  return [
    `${what}, waiting for a build slot`,
    slot.ahead ? `${slot.ahead} ahead` : 'next',
    slot.since ? ago(now - slot.since) : ''
  ]
    .filter(Boolean)
    .join(' · ')
}

/** One recent step: a tool call (name + detail, worded by the renderer) or a status line. */
export interface DetailStep {
  at: number
  /** A tool call's name; absent for a status line the agent wrote. */
  tool?: string
  text: string
}

/** What an expanded card adds to the card (main → renderer, `conductor:details`). */
export interface AgentDetails {
  /** Its last report, whole: the reply that ended its last turn (or, before any, its latest words). */
  report?: AgentLine
  /** The last few steps, oldest first. */
  steps: DetailStep[]
  /** The latest message it received (Conductor, the person, or a Superagent notice). */
  instruction?: Incoming
  /** Background tasks and sub-agents still live (a count; the renderer adds names when it has them). */
  background: number
  /** Commits on its branch not yet on main, newest first (at most 8). */
  commits: { sha: string; subject: string; at: number }[]
  /** What Superagent stopped after this agent was done ("Freed: 1 simulator, 3 processes"). */
  freed?: { sims: number; procs: number }
}

const STEP_KINDS = new Set(['tool', 'assistant', 'notice'])

/** Report, steps and instruction from a chat's recent events (oldest first). */
export function buildDetails(
  events: CardEvent[],
  n = 5,
  isLimit: IsLimit = defaultLimit
): Pick<AgentDetails, 'report' | 'steps' | 'instruction'> {
  let report: AgentLine | undefined
  let lastText: AgentLine | undefined
  const steps: DetailStep[] = []
  for (const e of events) {
    const d = parse(e)
    const kind = str(d.kind) || e.kind
    if (kind === 'assistant') {
      const text = str(d.text).trim()
      if (text && !isLimit(text)) lastText = { text, at: e.ts }
    }
    // The reply standing when a turn ended is that turn's report.
    if (kind === 'turn_end' && lastText) report = lastText
    if (!STEP_KINDS.has(kind)) continue
    if (kind === 'tool') {
      const name = str(d.name)
      if (name) steps.push({ at: e.ts, tool: name, text: str(d.detail) })
    } else {
      const text = str(d.text).trim()
      // A status line is short; a long reply is the report, shown whole above.
      if (text && text.length <= 240 && !isLimit(text))
        steps.push({ at: e.ts, text: firstSentence(text) })
    }
  }
  const { incoming } = readTail(events, isLimit)
  const shown = report ?? lastText
  return {
    report: shown,
    // The report is shown whole; its words are not a step as well.
    steps: steps.filter((st) => st.tool || !shown || st.at !== shown.at).slice(-n),
    ...(incoming ? { instruction: incoming } : {})
  }
}

/** Whether two lines say the same thing (so a card never shows one twice). */
export function sameText(a: string, b: string): boolean {
  const norm = (x: string): string =>
    x
      .replace(/[`*_>#…]+/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase()
  const x = norm(a)
  const y = norm(b)
  return !!x && !!y && (x === y || x.startsWith(y) || y.startsWith(x))
}
