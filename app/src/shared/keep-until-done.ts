/**
 * "Keep going until done": a per-agent switch (2026-12-11, "Do we have persistent run feature?").
 * While it is on, an agent is sent on whenever its turn ends without an honest DONE: a stall, a cut
 * or failed turn, a usage limit (after the account switch had its window), a quiet "want me to
 * continue?" or "next I'll…", a lost process, an app restart. It never gets past what only the
 * person can give (an ask block, a permission, a release / deploy / merge / mail / ticket go), and
 * it stops on DONE or READY TO CHECK, on a ceiling (MAX_CONTINUES or MAX_RUN_MS), when the person
 * turns it off or stops the agent.
 *
 * Pure rules, shared by main and tests; the wiring (events, timers, sending) is
 * main/keep-until-done.ts. The older keep-going keeper (shared/conductor-keepgoing.ts, 6 nudges) and
 * the stall watcher (shared/conductor-stall.ts, 3 resumes) leave an agent with this switch alone:
 * this is the one that sends it on.
 */
import { NO_SELF_ANSWER, openRequestIn } from './awaits-person'
import { statusLine, waitsOnPerson } from './conductor-state'
import { judgeIdle } from './conductor-keepgoing'
import { LIMIT_GRACE_MS } from './conductor-stall'
import { isNetworkFailure, networkRetryMs } from './network-failure'

/** Continues in one run (a message from the person starts a new run). */
export const MAX_CONTINUES = 50
/** Longest a run goes on, from its start (the switch going on, or the person's last message). */
export const MAX_RUN_MS = 12 * 3_600_000
/**
 * What a run may cost (list-price dollars, the CLI's own `total_cost_usd`) before the keeper stops
 * sending it on and the person is asked "continue at this cost?" (token audit 2026-12-18, item 7: one
 * keep-going chat was 42% of a week, $2.2k, and nobody was asked). A "yes" from the person starts a
 * new run, with a new allowance.
 */
export const COST_ASK_USD = 200

/**
 * The cost of a run from a chat's `turn_end` events (cumulative `costUsd` per CLI process): the
 * delta of each turn ended at or after `since`. A process that restarted counts from 0 again
 * (its first value is that turn's cost).
 */
export function runCostFrom(turns: { ts: number; costUsd?: number | null }[], since: number): number {
  let prev: number | null = null
  let sum = 0
  for (const t of turns) {
    const c = typeof t.costUsd === 'number' && Number.isFinite(t.costUsd) ? t.costUsd : null
    if (c == null) continue
    const d = prev == null ? c : c >= prev ? c - prev : c
    prev = c
    if (t.ts >= since) sum += d
  }
  return sum
}

/** "$212" */
export const usd = (n: number): string => `$${Math.round(n).toLocaleString('en-US')}`

/** The card's note when the keeper stopped at the cost line. */
export function costNote(spent: number, cap = COST_ASK_USD): string {
  return `Paused at ${usd(spent)} this run (over ${usd(cap)}): continue at this cost?`
}

/** What Main is told: ask the person, never send it on by itself. */
export function costAskNotice(name: string, spent: number, cap = COST_ASK_USD): string {
  return (
    `[Superagent] ${name} keeps going until done and has used about ${usd(spent)} in this run (list price), over the ${usd(cap)} line, so Superagent stopped sending it on. ` +
    `Ask the person now with an ask block: "${name} has cost about ${usd(spent)} so far and is not done. Continue at this cost?" with the options ` +
    `"Continue" (hint: another ${usd(cap)} before it asks again) and "Stop here" (hint: it stays as it is; you can send it on later). ` +
    `Do not send it on before they answer. If they pick Continue, send it on with conductor_send_to_session (that starts a new run). If they pick Stop, leave it and say so in one line.`
  )
}

/** The longest pause between two continues. */
export const MAX_BACKOFF_MS = 10 * 60_000
/** Look again this often while it waits on its own background work or the load. */
export const BUSY_RETRY_MS = 30_000

/**
 * The pause before the next continue: 3 s for the first two, then 15 s doubling to 10 min; every
 * continue that got nowhere (no tool, the same words) doubles it again.
 */
export function backoffMs(continues: number, idleStrikes = 0): number {
  const base = continues < 2 ? 3_000 : 15_000 * 2 ** (continues - 2)
  return Math.min(MAX_BACKOFF_MS, base * 2 ** Math.min(idleStrikes, 6))
}

export interface PersistRun {
  /** Continues sent in this run (kept in the store: it survives a restart). */
  count: number
  /** When the run started (kept in the store). */
  startedAt: number
  /** Continued turns in a row that got nowhere. */
  idleStrikes: number
  /** The fingerprint of the reply after our last continue. */
  lastPrint: string
  /** The last thing sent to it was our continue. */
  awaiting: boolean
  /** When the last continue went. */
  lastSentAt: number
  /** Tries in a row that met the network being down (never counted against the ceiling). */
  netTries: number
}

export const freshPersistRun = (now: number, count = 0, startedAt = now): PersistRun => ({
  count,
  startedAt,
  idleStrikes: 0,
  lastPrint: '',
  awaiting: false,
  lastSentAt: 0,
  netTries: 0
})

export interface PersistFacts {
  now: number
  /** The switch. */
  on: boolean
  closed: boolean
  /** A turn is running (or its process has background work that is its own). */
  working: boolean
  /** When its last turn ended; null: none seen. */
  endedAt: number | null
  /** That turn ended ok (false: failed, cut or interrupted). */
  ok: boolean
  /** Its last words in that turn, the agent_status call folded in. */
  reply: string
  tools: number
  /** The person pressed Stop on it. */
  stoppedByPerson: boolean
  /** An open permission, an ask block or a question relayed to the person. */
  needsPerson: boolean
  /** A state set by hand (Later, Finished, Not finished) holds until its next turn. */
  handMarked: boolean
  /** Its spawn is held for the load, or it waits for a build slot. */
  held: boolean
  /** Live background tasks, Monitors or sub-agents. */
  background: number
  endedOnLimit: boolean
  /** Every account is out: a timer resumes it at the reset. */
  limitScheduled: boolean
  /** The person picks the account. */
  limitAsk: boolean
  endedOnNetwork: boolean
  /** List-price dollars this run has used so far (runCostFrom). Unknown: no cost line. */
  runCostUsd?: number
  /** The cost line for this agent (default COST_ASK_USD). */
  costCapUsd?: number
  /** Test runs only: shrinks the pauses (COVE_E2E_KEEP_SCALE). */
  backoffScale?: number
}

export type PersistDecision =
  | { act: 'continue'; text: string; why: string }
  /** Look again at this moment (ms). */
  | { act: 'wait'; at: number; why: string }
  /**
   * Done for this run; `note` is for the card. `final`: it reported DONE or READY TO CHECK.
   * `cost`: stopped at the cost line, the person is asked whether to go on (costAskNotice).
   */
  | { act: 'stop'; note: string; final: boolean; cost?: number }
  | { act: 'none'; why: string }

function plain(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[`*_>#]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** A fingerprint that ignores case, spacing and numbers (the same words again). */
export function printOf(reply: string): string {
  return plain(reply)
    .toLowerCase()
    .replace(/\d+/g, '#')
    .replace(/[^a-z#]+/g, ' ')
    .trim()
    .slice(-240)
}

/** What only the person can give besides an ask block: a release, deploy, merge, mail or ticket go. */
const GO_ACTION = '(?:release|ship|deploy|publish|merge|push to (?:main|master|prod\\w*)|land|send (?:the |this |that )?(?:mail|email|e-mail|message|newsletter)|mail|email|ticket|jira|tag|testflight|app store|go live|promote)'
const WAITS_FOR_GO = new RegExp(
  `\\b(?:waiting (?:for|on)|awaiting|need|needs|require|requires|until)\\b[^.?!]{0,60}\\b(?:your|the person'?s|pung'?s)\\s+(?:go|go-ahead|go ahead|ok|okay|approval|approve|sign-?off|yes|confirmation|decision)\\b` +
    `|\\b(?:want|would you like|shall|should|ok to|okay to|can|may|do you want)\\b[^.?!]{0,30}\\b(?:me|i|we)?\\s*(?:to\\s+)?${GO_ACTION}\\b[^.?!]{0,80}\\?` +
    `|\\b${GO_ACTION}\\b[^.?!]{0,60}\\b(?:needs|need|requires?|waits? for|after)\\b[^.?!]{0,30}\\b(?:your|a)\\s+(?:go|approval|ok|okay|yes|sign-?off)\\b` +
    `|\\bsay (?:the word|go)\\b[^.?!]{0,40}\\b${GO_ACTION}\\b`,
  'i'
)

/** The reply ends on a step that is the person's: a release, deploy, merge, mail or ticket go. */
export function waitsForGo(reply: string): boolean {
  const tail = plain(reply).slice(-500)
  return WAITS_FOR_GO.test(tail)
}

/** Why a reply is the person's to answer, or null. */
export function personsReason(f: Pick<PersistFacts, 'reply' | 'needsPerson'>): string | null {
  if (f.needsPerson) return 'it waits on you (an ask, a permission or a question)'
  const open = openRequestIn(f.reply)
  if (open) return `it waits on you (${open})`
  const line = statusLine(f.reply)
  if (line?.state === 'needs-you') return 'its status says it needs you'
  if (line?.state === 'waiting' && waitsOnPerson(line.why)) return `it waits on you (${line.why})`
  if (waitsForGo(f.reply)) return 'it waits for your go (a release, deploy, merge, mail or ticket)'
  const judged = judgeIdle(f.reply)
  if (judged.kind === 'needs-person') return judged.why
  return null
}

/** What the agent is told. Opens with [Conductor] (system-notice.ts reads it as a resume). */
export function continueMessage(why: string, quiet: boolean): string {
  return (
    `[Conductor] Keep going until the task is done: ${why}. ` +
    `${quiet ? 'Yes, carry on with it. ' : ''}Pick up your last step and finish the whole task. ` +
    `When everything is done and checked, end with your status line DONE (or READY TO CHECK: <what to look at>). ` +
    `Stop only for a decision, a permission or access only the person can give (ask it as an ask block), or a release, deploy, merge, mail or ticket go. ${NO_SELF_ANSWER}`
  )
}

const OFFER =
  /\b(?:want me to|would you like me to|shall i|should i|do you want me to|let me know if you(?:'d| would)? like|say the word|ready to (?:continue|proceed))\b/i
const NEXT =
  /\b(?:next,? i(?:'ll| will)|i(?:'ll| will) (?:now|next|then)\b|still (?:need|have) to|not (?:yet )?(?:finished|done|complete)\b|remaining|left to do|to be continued|pausing here|stopping here)\b/i

/** Why a turn that ended without DONE is sent on, in the agent's own terms. */
function whyContinue(f: PersistFacts): { why: string; quiet: boolean } {
  if (f.endedOnLimit) return { why: 'your turn was cut by a usage limit', quiet: false }
  if (f.endedOnNetwork) return { why: 'your last turn was cut by a network outage, and the Mac is back online', quiet: false }
  if (!f.ok) return { why: 'your last turn ended before it finished', quiet: false }
  const text = plain(f.reply)
  if (!text) return { why: 'your last turn ended without a report', quiet: false }
  const tail = text.slice(-400)
  if (OFFER.test(tail) && /\?\s*$|continue|proceed|go ahead/i.test(tail))
    return { why: 'you stopped to ask whether to go on', quiet: true }
  if (NEXT.test(tail)) return { why: 'your last message says there is more to do', quiet: false }
  return { why: 'your last turn ended without a DONE status', quiet: false }
}

/**
 * The whole decision for one agent at one moment. Mutates nothing: the caller keeps the run
 * (`noteContinued`, `afterTurn`).
 */
export function persistDecision(f: PersistFacts, run: PersistRun): PersistDecision {
  if (!f.on) return { act: 'none', why: 'switched off' }
  if (f.closed) return { act: 'none', why: 'closed' }
  if (f.working) return { act: 'none', why: 'working' }
  if (f.endedAt == null) return { act: 'none', why: 'no turn ended' }
  if (f.stoppedByPerson) return { act: 'none', why: 'stopped by the person' }
  // What only the person can give, read first: never a continue on top of it.
  const person = personsReason(f)
  if (person) return { act: 'none', why: person }
  if (f.handMarked) return { act: 'none', why: 'state set by hand' }

  // An honest end: its own status line says DONE or READY TO CHECK.
  const line = statusLine(f.reply)
  if (line?.state === 'done') return { act: 'stop', note: 'It reported DONE', final: true }
  if (line?.state === 'ready') return { act: 'stop', note: 'It is ready for your check', final: true }

  if (run.count >= MAX_CONTINUES)
    return {
      act: 'stop',
      note: `Stopped after ${MAX_CONTINUES} continues; it is still not done`,
      final: false
    }
  if (f.now - run.startedAt >= MAX_RUN_MS)
    return {
      act: 'stop',
      note: `Stopped after ${Math.round(MAX_RUN_MS / 3_600_000)} h; it is still not done`,
      final: false
    }

  // The cost line: the person decides whether a run this expensive goes on, never the keeper.
  const cap = f.costCapUsd ?? COST_ASK_USD
  if (f.runCostUsd != null && cap > 0 && f.runCostUsd >= cap)
    return { act: 'stop', note: costNote(f.runCostUsd, cap), final: false, cost: f.runCostUsd }

  // Its own background work or the load may end without a new turn: look again then.
  if (f.background > 0 || f.held)
    return { act: 'wait', at: f.now + BUSY_RETRY_MS, why: f.held ? 'it is held for the load' : 'its background work runs' }

  if (f.endedOnLimit) {
    if (f.limitAsk) return { act: 'none', why: 'the person picks the account' }
    if (f.limitScheduled) return { act: 'none', why: 'it resumes at the limit reset' }
    // The account switch moves it and sends again; step in only if nothing started in its window.
    if (f.now - f.endedAt < LIMIT_GRACE_MS)
      return { act: 'wait', at: f.endedAt + LIMIT_GRACE_MS, why: 'the account switch has its window' }
  }

  // The Mac was offline: nothing the agent did was wrong. Retry with a growing pause; none of it
  // counts toward the ceiling.
  if (f.endedOnNetwork && !f.endedOnLimit) {
    const at = Math.max(f.endedAt, run.lastSentAt) + networkRetryMs(run.netTries)
    if (f.now < at) return { act: 'wait', at, why: 'the network was down' }
    const m = whyContinue(f)
    return { act: 'continue', text: continueMessage(m.why, m.quiet), why: m.why }
  }

  const at = Math.max(f.endedAt, run.lastSentAt) + backoffMs(run.count, run.idleStrikes) * (f.backoffScale ?? 1)
  if (f.now < at) return { act: 'wait', at, why: 'backoff' }
  const m = whyContinue(f)
  return { act: 'continue', text: continueMessage(m.why, m.quiet), why: m.why }
}

/** A turn ended: did it answer our continue with anything? Updates the run. */
export function afterTurn(run: PersistRun, turn: { tools: number; reply: string }): void {
  // The network was down: that try says nothing about the agent, so it is neither a strike nor the
  // words the next reply is compared with (as in conductor-stall.ts).
  if (isNetworkFailure(turn.reply)) {
    run.awaiting = false
    return
  }
  const print = printOf(turn.reply)
  if (run.awaiting) {
    const stuck = turn.tools === 0 || (print !== '' && print === run.lastPrint)
    run.idleStrikes = stuck ? run.idleStrikes + 1 : 0
  }
  run.awaiting = false
  run.lastPrint = print
}

/** A continue is on its way. `network`: it does not count against the ceiling. */
export function noteContinued(run: PersistRun, now: number, network: boolean): void {
  run.awaiting = true
  run.lastSentAt = now
  if (network) run.netTries += 1
  else {
    run.count += 1
    run.netTries = 0
  }
}

/** The label on the card: "keeps going · 3". */
export function keepChip(s: {
  keepUntilDone?: boolean
  keepRunCount?: number
  keepRunNote?: string
}): { label: string; title: string; stopped: boolean } | null {
  if (!s.keepUntilDone) return null
  const n = s.keepRunCount ?? 0
  const note = s.keepRunNote ?? ''
  return {
    label: n > 0 ? `keeps going · ${n}` : 'keeps going',
    title:
      (note
        ? `${note}. `
        : 'Keep going until done: it is sent on whenever it stops without DONE. ') +
      (n > 0 ? `Sent on ${n}× in this run (up to ${MAX_CONTINUES} or ${MAX_RUN_MS / 3_600_000} h).` : ''),
    stopped: !!note
  }
}
