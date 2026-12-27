/**
 * Whether a Conductor routing call (spawn, send, rename, close, merge, reopen, connect) really
 * happened, read from its RESULT, never from the call. A refused or failed call must not read
 * "Started" / "Sent": a guard that turned a brief away created nothing.
 *
 * Success means the result came back without an error and named the agent it acted on
 * ("[agent:<chat id>]", `agentMark` in shared/conductor.ts). Receipts are judged when the
 * transcript is rendered, so transcripts saved before this existed read right too.
 */
import { CUT_WHILE_RUNNING, STOPPED_EARLY, plainWhy, routingTool, outcomeOfResult, isRedirectResult } from '../../../shared/routing-outcome'
import { isStubBrief } from '../../../shared/held-spawn'

export type ReceiptOutcome = 'pending' | 'ok' | 'failed'
/** What a receipt row shows: the receipt, a quiet "Not started: why" line, or nothing. */
export type ReceiptVerdict = 'show' | 'failed' | 'hide'

export interface ReceiptCall {
  id: string
  name: string
  ref?: { chatId?: string; ticket?: number; title?: string }
  /** Set when the call is made ('pending') and again when its result arrives. */
  outcome?: ReceiptOutcome
  /** Why it failed: the tool's own words. */
  why?: string
  /** A spawn Superagent sent to the agent that already had the work: a send, not a new agent. */
  redirected?: boolean
}

/** A call that really started a new agent (a redirected spawn was a send). */
const isNewAgent = (s: ReceiptCall): boolean => routingTool(s.name) === 'conductor_spawn_session' && !s.redirected

export { STOPPED_EARLY, plainWhy, routingTool, outcomeOfResult, isRedirectResult }

/** A call's outcome, with the rule for transcripts saved before outcomes were kept. */
export function outcomeOf(c: ReceiptCall): ReceiptOutcome {
  if (c.outcome) return c.outcome
  // Saved by main for a turn no window showed, before it kept outcomes (main/legacy-routing.ts):
  // no ref and no outcome says nothing about the call. Unknown is not "Not closed": draw nothing.
  if (!c.ref) return 'pending'
  // Older transcripts: the result's agent id was copied into ref.chatId only on success
  // (a refused spawn has none). A send whose input named a chat id cannot be told apart.
  return c.ref?.chatId ? 'ok' : 'failed'
}

const norm = (s?: string): string => (s ?? '').trim().toLowerCase()

/** Whether a later successful call did what this failed one tried. */
function sameTarget(tool: string, a: ReceiptCall, b: ReceiptCall): boolean {
  if (tool === 'conductor_spawn_session')
    return !!norm(a.ref?.title) && norm(a.ref?.title) === norm(b.ref?.title)
  if (a.ref?.ticket != null && a.ref.ticket === b.ref?.ticket) return true
  return !!a.ref?.chatId && a.ref.chatId === b.ref?.chatId
}

/**
 * What each routing call in a transcript shows, by tool id (other tools are not in the map).
 * - ok → the receipt;
 * - pending → nothing yet (the receipt appears once the result says it happened);
 * - failed → a quiet "Not started: why" line, hidden when the same thing then succeeded: a later
 *   success of the same tool on the same target, or the very next routing call, if it is the same
 *   tool and succeeded or is still running (a retry with a reworded brief and title). Also hidden when
 *   it was cut while running: it went through as a rule, so "Not sent" would be wrong.
 */
export function receiptVerdicts(calls: ReceiptCall[]): Map<string, ReceiptVerdict> {
  const routing = calls.flatMap((c) => {
    const tool = routingTool(c.name)
    return tool ? [{ c, tool, outcome: outcomeOf(c) }] : []
  })
  const out = new Map<string, ReceiptVerdict>()
  routing.forEach(({ c, tool, outcome }, i) => {
    if (outcome === 'ok') return void out.set(c.id, 'show')
    if (outcome === 'pending') return void out.set(c.id, 'hide')
    const later = routing.slice(i + 1).filter((r) => r.outcome === 'ok' && r.tool === tool)
    const next = routing[i + 1]
    // A refused change to a card stays said: the next one is about another field or on the person's word.
    const retried =
      tool !== 'conductor_update_session' &&
      (later.some((r) => sameTarget(tool, c, r.c)) ||
        (!!next && next.tool === tool && next.outcome !== 'failed'))
    out.set(c.id, retried || plainWhy(c.why) === CUT_WHILE_RUNNING ? 'hide' : 'failed')
  })
  return out
}

// ---- one task, one receipt ---------------------------------------------------------------------

/** A routing call as the collapse needs it: who it named, its brief, and which turn it was in. */
export interface ReceiptStep extends ReceiptCall {
  route?: { text?: string }
  /** The number of person messages before it: calls of one turn share it. */
  turn?: number
}

/** What the one receipt of a task shows instead of the call's own: the agent, the real brief. */
export interface ReceiptMerge {
  ref?: ReceiptCall['ref']
  text?: string
  queued?: false
}

/** A brief opener that only talks to the agent about the previous message. */
const PREAMBLE =
  /^(?:ignore (?:the|my) (?:previous|last|earlier) (?:line|lines|message)s?\.?\s*)?(?:here is your (?:full|whole|real) (?:task|brief)[.:]?\s*)?/i

/** The brief a receipt shows: none for a stub ("Start the held brief for #166…"), no preamble. */
export function receiptBrief(text: string | undefined): string {
  if (!text || isStubBrief(text)) return ''
  return text.replace(PREAMBLE, '').trim()
}

/**
 * One task's routing calls in one turn become ONE receipt (MOFF 2026-12-02: "Started #166",
 * "Started #167" with a stub brief, "Sent to #167: Ignore the previous line…", "Closed #166").
 * A group is the shown calls of one turn that name the same agent, joined across agents by a
 * spawn of the same title. Only a group with a spawn collapses (a send then a close of one agent
 * stays two lines). It keeps its first spawn's line, naming the agent that is left at the end (not
 * closed in the group), with the last real brief; every other call of the group is hidden.
 */
export function collapseReceipts(
  steps: ReceiptStep[],
  verdicts: Map<string, ReceiptVerdict>
): { verdicts: Map<string, ReceiptVerdict>; merges: Map<string, ReceiptMerge> } {
  const out = new Map(verdicts)
  const merges = new Map<string, ReceiptMerge>()
  const shown = steps.filter((s) => routingTool(s.name) && verdicts.get(s.id) === 'show')
  // Union-find over the shown calls of each turn.
  const parent = shown.map((_, i) => i)
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i])))
  const join = (a: number, b: number): void => void (parent[root(a)] = root(b))
  const keys = (s: ReceiptStep): string[] => {
    const k: string[] = []
    if (s.ref?.chatId) k.push('c:' + s.ref.chatId)
    if (s.ref?.ticket != null) k.push('t:' + s.ref.ticket)
    if (isNewAgent(s) && norm(s.ref?.title)) k.push('n:' + norm(s.ref?.title))
    return k
  }
  const seen = new Map<string, number>()
  shown.forEach((s, i) => {
    for (const k of keys(s)) {
      const at = `${s.turn ?? 0}|${k}`
      const j = seen.get(at)
      if (j != null) join(i, j)
      else seen.set(at, i)
    }
  })
  const groups = new Map<number, ReceiptStep[]>()
  shown.forEach((s, i) => groups.set(root(i), [...(groups.get(root(i)) ?? []), s]))
  for (const g of groups.values()) {
    const spawns = g.filter(isNewAgent)
    if (g.length < 2 || !spawns.length) continue
    const closed = new Set(
      g
        .filter((s) => routingTool(s.name) === 'conductor_close_session')
        .flatMap((s) => [s.ref?.chatId, s.ref?.ticket != null ? `#${s.ref.ticket}` : undefined])
        .filter(Boolean)
    )
    const isClosed = (s: ReceiptStep): boolean =>
      (!!s.ref?.chatId && closed.has(s.ref.chatId)) ||
      (s.ref?.ticket != null && closed.has(`#${s.ref.ticket}`))
    const working = g.filter((s) => routingTool(s.name) !== 'conductor_close_session')
    const left = [...working].reverse().find((s) => !isClosed(s)) ?? working[working.length - 1]
    // The task itself: the last real spawn brief, else what was sent after a stub.
    const briefOf = (list: ReceiptStep[]): string =>
      [...list]
        .reverse()
        .map((s) => receiptBrief(s.route?.text))
        .find(Boolean) ?? ''
    const brief = briefOf(spawns) || briefOf(working)
    const keep = spawns[0]
    g.forEach((s) => out.set(s.id, s === keep ? 'show' : 'hide'))
    merges.set(keep.id, {
      ref: { ...keep.ref, ...left.ref, title: left.ref?.title ?? keep.ref?.title },
      text: brief,
      // Started in the end, held or not at first.
      ...(left !== keep || g.some((s) => s !== keep && s.ref?.chatId === keep.ref?.chatId)
        ? { queued: false as const }
        : {})
    })
  }
  return { verdicts: out, merges }
}

/** A refused close in plain words: the reason, without what was meant for the Conductor. */
export function refusalReason(why: string | undefined): string {
  return (why ?? '')
    .replace(/^\s*(?:Not closed|Not finished):\s*/i, '')
    .replace(/^Not finished:\s*/i, '')
    .split(/\s*(?:Next: |Ask the person exactly )/)[0]
    .replace(/[:.\s]+$/, '')
}

/** Refused closes of one turn, told in one line: which agents, and why each. */
export interface RefusalFold {
  names: string[]
  /** Said when every refusal gave the same reason. */
  why: string
  /** One line per agent, for the tooltip. */
  detail: string
}

/**
 * Two or more closes refused in one turn (between two messages of the person) fold into the FIRST one's
 * line; the others are hidden (2026-12-25: 14 "Not closed" blocks stacked in the chat). An agent tried
 * again counts once, with its latest reason. One refusal alone keeps its own line.
 */
export function foldRefusals(
  steps: ReceiptStep[],
  verdicts: Map<string, ReceiptVerdict>
): { verdicts: Map<string, ReceiptVerdict>; folds: Map<string, RefusalFold> } {
  const out = new Map(verdicts)
  const folds = new Map<string, RefusalFold>()
  const turns = new Map<number, ReceiptStep[]>()
  for (const s of steps)
    if (routingTool(s.name) === 'conductor_close_session' && verdicts.get(s.id) === 'failed')
      turns.set(s.turn ?? 0, [...(turns.get(s.turn ?? 0) ?? []), s])
  for (const group of turns.values()) {
    if (group.length < 2) continue
    const by = new Map<string, string>()
    for (const s of group)
      by.set(
        s.ref?.ticket != null ? `#${s.ref.ticket}` : s.ref?.title || 'an agent',
        refusalReason(plainWhy(s.why))
      )
    const reasons = new Set(by.values())
    group.slice(1).forEach((s) => out.set(s.id, 'hide'))
    folds.set(group[0].id, {
      names: [...by.keys()],
      why: reasons.size === 1 ? [...reasons][0] : '',
      detail: [...by].map(([n, w]) => (w ? `${n}: ${w}` : n)).join('\n')
    })
  }
  return { verdicts: out, folds }
}
