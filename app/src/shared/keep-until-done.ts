/**
 * "Until done": an opt-in mode of any chat (Settings under the message box), an agent (its menu, its
 * header) or a Conductor's Main. Off by default. Began as "Keep going until done" for agents only
 * (2026-12-11, "Do we have persistent run feature?"); since 2026-12-27 it is also what the panel's
 * "Keep going" row switches ("lets have it as a mode"), whose own six-round loop is gone.
 * While it is on, a chat is sent on whenever its turn ends without an honest DONE: a stall, a cut
 * or failed turn, a usage limit (after the account switch had its window), a quiet "want me to
 * continue?" or "next I'll…", a lost process, an app restart. It never gets past what only the
 * person can give (an ask block, a permission, a release / deploy / merge / mail / ticket go), and
 * it stops on DONE or READY TO CHECK, on a ceiling (MAX_CONTINUES or MAX_RUN_MS), after
 * MAX_NO_PROGRESS continues in a row that changed nothing, when the person turns it off or stops the
 * agent. A real wait ("WAITING ON CI") is left to whoever watches it, or looked at rarely.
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

/** Continues in a row that changed nothing (no tool, the same words, the same wait) before it stops. */
export const MAX_NO_PROGRESS = 3
/** A wait nobody watches for the agent ("WAITING ON the partner's build") is looked at this late, then 2x, 4x. */
export const WAIT_LOOK_MS = 10 * 60_000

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
  /** What it said it waits on in that reply ('' when it did not wait). */
  lastWait: string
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
  lastWait: '',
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
  /** Superagent watches what it waits on and tells it itself (conductor-waits.ts). */
  waitWatched?: boolean
  /** A /loop runs in this chat: it already brings the agent back. */
  loop?: boolean
  /**
   * A Conductor's Main: how many of its agents work now, and how many stopped with work Main can move
   * on. It follows its agents; it is not asked "anything left?" while they work.
   */
  main?: { working: number; open: number }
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
  /** Left alone. `note`: what the panel says it waits for ("Waiting for you: …"). */
  | { act: 'none'; why: string; note?: string }

function plain(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[`*_>#]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** The same words again: ignores case and spacing, never numbers ("step 4 is in" is not "step 3 is in"). */
export function printOf(reply: string): string {
  return plain(reply)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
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
  // Any other question it ends on is the person's too; only "shall I continue?" is not one.
  const tail = plain(f.reply).slice(-400)
  if (/\?["')\]]*$/.test(tail) && !onlyAsksToGoOn(tail)) return 'it asked you a question'
  if (OVER_TO_YOU.test(tail.slice(-240))) return 'it says the next step is yours'
  return null
}

/** Handing over without a question mark: "restart it, then tell me", "I need you to approve…". */
const OVER_TO_YOU =
  /\b(?:then tell me|tell me (?:when|once)|let me know (?:when|once|which|what|how)|once you(?:'ve| have)|i need (?:you|your)\b|waiting (?:on|for) you\b|over to you|needs? you to)\b/i

const GO_ON_OFFER =
  /\b(?:want|would you like|do you want|shall|should|can|may)\s+(?:me|i|we)\b[^.?!]{0,30}\b(?:continue|proceed|keep going|carry on|go on|move on|next step|the rest|remaining|finish)\b[^.?!]{0,80}\?["')\]]*$/i
const RISKY =
  /\b(?:delete|drop|remove|wipe|erase|overwrite|discard|destroy|force|reset|prod|production|live|release|deploy|merge|publish|send|pay|buy|purchase|password|credentials?)\b/i

/** "Want me to continue with the e2e run?": a plain offer to carry on, with nothing in it to decide. */
export function onlyAsksToGoOn(tail: string): boolean {
  const q = /[^.?!]*\?["')\]]*$/.exec(tail)?.[0] ?? ''
  return GO_ON_OFFER.test(q) && !RISKY.test(q) && !/\bor\b/i.test(q)
}

/** Its reply itself says there is more to do: what turning the mode on in an idle chat looks for. */
export function saysMoreToDo(reply: string): boolean {
  const tail = plain(reply).slice(-400)
  if (!tail || statusLine(reply)?.state === 'done' || personsReason({ reply, needsPerson: false })) return false
  return NEXT.test(tail) || onlyAsksToGoOn(tail)
}

/** How the note of a run stopped for lack of progress opens (a restart does not try it again). */
export const NO_PROGRESS_NOTE = 'Stopped, no progress:'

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

/**
 * What a Conductor's Main is told: go by what its agents report and by what the person already
 * allowed. It hands Main no go of its own.
 */
export function mainContinueMessage(why: string, open: number): string {
  return (
    `[Superagent] Until done is on in this chat: ${why}${open ? `, and ${open} ${open === 1 ? 'agent has' : 'agents have'} stopped with work left` : ''}. ` +
    `Look at where they stand and take the next step yourself: read check results, send on what a finished dependency unblocks, get failed checks fixed. ` +
    `Where the person already gave a go for exactly this step, act on it and do not ask for it again. This message is not a go: ` +
    `a release, deploy, merge, delete, mail, ticket or payment they have not allowed, a permission and any question an agent asks them stay theirs (relay it once, as an ask block). ` +
    `When nothing is left for you to do now, end with DONE, or WAITING ON <what>. ${NO_SELF_ANSWER}`
  )
}

/** Why a turn that ended without DONE is sent on, in the agent's own terms. */
function whyContinue(f: PersistFacts): { why: string; quiet: boolean } {
  if (f.endedOnLimit) return { why: 'your turn was cut by a usage limit', quiet: false }
  if (f.endedOnNetwork) return { why: 'your last turn was cut by a network outage, and the Mac is back online', quiet: false }
  if (!f.ok) return { why: 'your last turn ended before it finished', quiet: false }
  const text = plain(f.reply)
  if (!text) return { why: 'your last turn ended without a report', quiet: false }
  const tail = text.slice(-400)
  if (OFFER.test(tail) && !RISKY.test(tail.slice(-160)) && /\?\s*$|continue|proceed|go ahead/i.test(tail))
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
  if (f.loop) return { act: 'none', why: 'a /loop brings it back', note: 'Waiting: the /loop in this chat brings it back' }
  // What only the person can give, read first: never a continue on top of it.
  const person = personsReason(f)
  if (person) return { act: 'none', why: person, note: `Waiting for you: ${person}` }
  if (f.handMarked) return { act: 'none', why: 'state set by hand' }

  // An honest end: its own status line says DONE or READY TO CHECK.
  const line = statusLine(f.reply)
  if (line?.state === 'done') return { act: 'stop', note: 'It reported DONE', final: true }
  if (line?.state === 'ready') return { act: 'stop', note: 'It is ready for your check', final: true }

  // Main follows its agents: their reports wake it, so nothing is sent while they work.
  const cut = !f.ok || f.endedOnLimit || f.endedOnNetwork
  if (f.main && !cut) {
    if (f.main.working > 0)
      return {
        act: 'none',
        why: 'its agents are working',
        note: `Waiting: ${f.main.working} ${f.main.working === 1 ? 'agent is' : 'agents are'} working and will report here`
      }
    if (f.main.open === 0) return { act: 'stop', note: 'Nothing is left for its agents to do', final: true }
  }

  const waits = line?.state === 'waiting' && !cut
  if (waits && f.waitWatched)
    return { act: 'none', why: `it waits on ${line.why}`, note: `Waiting on ${line.why}: it goes on when that happened` }

  if (run.idleStrikes >= MAX_NO_PROGRESS)
    return {
      act: 'stop',
      note: waits
        ? `${NO_PROGRESS_NOTE} it still waits on ${line.why}`
        : `${NO_PROGRESS_NOTE} ${MAX_NO_PROGRESS} tries in a row changed nothing`,
      final: false
    }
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

  const pause = waits
    ? WAIT_LOOK_MS * 2 ** Math.min(run.idleStrikes, 3)
    : backoffMs(run.count, run.idleStrikes)
  const at = Math.max(f.endedAt, run.lastSentAt) + pause * (f.backoffScale ?? 1)
  if (f.now < at) return { act: 'wait', at, why: waits ? `it waits on ${line.why}` : 'backoff' }
  const m = waits
    ? { why: `you said you wait on ${line.why}. Look once whether that happened; if not, say WAITING ON it again`, quiet: false }
    : whyContinue(f)
  const text = f.main ? mainContinueMessage(m.why, f.main.open) : continueMessage(m.why, m.quiet)
  return { act: 'continue', text, why: m.why }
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
  const line = statusLine(turn.reply)
  const wait = line?.state === 'waiting' ? printOf(line.why) : ''
  const same = (print !== '' && print === run.lastPrint) || (wait !== '' && wait === run.lastWait)
  const stuck = turn.tools === 0 || same
  if (run.awaiting) run.idleStrikes = stuck ? run.idleStrikes + 1 : 0
  // Woken by something else (a finished wait, an agent's report) and it moved: not stuck any more.
  else if (!stuck) run.idleStrikes = 0
  run.awaiting = false
  run.lastWait = wait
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

/** "45 min", "3 h 20 min" */
export function ranFor(ms: number): string {
  const min = Math.max(0, Math.floor(ms / 60_000))
  const h = Math.floor(min / 60)
  return h ? `${h} h${min % 60 ? ` ${min % 60} min` : ''}` : `${min} min`
}

/** The limits in words, the same wherever the mode is explained. */
export const LIMITS_TEXT = `${MAX_CONTINUES} times, ${MAX_RUN_MS / 3_600_000} hours, $${COST_ASK_USD}`

/** A note about a wait is not a stop: the run goes on by itself or by the person's answer. */
const stoppedNote = (note: string): boolean => !!note && !/^Waiting\b/.test(note)

/** What the settings panel says about a chat's run (the switch's row, and why it stopped). */
export interface UntilDoneState {
  on: boolean
  count: number
  /** null: no run yet, it starts with the person's next message. */
  startedAt: number | null
  note: string
}

export const UNTIL_DONE_OFF: UntilDoneState = { on: false, count: 0, startedAt: null, note: '' }

/** Beside the name: "sent on 3 of 50 · 1 h 12 min of 12 h". */
export function runLine(s: UntilDoneState, now: number): string | null {
  if (!s.on || (s.count === 0 && !s.note)) return null
  const time = s.startedAt != null && !stoppedNote(s.note) ? ` · ${ranFor(now - s.startedAt)} of ${MAX_RUN_MS / 3_600_000} h` : ''
  return `sent on ${s.count} of ${MAX_CONTINUES}${time}`
}

/** The label on the card: "until done · 3". */
export function keepChip(s: {
  keepUntilDone?: boolean
  keepRunCount?: number
  keepRunNote?: string
}): { label: string; title: string; stopped: boolean } | null {
  if (!s.keepUntilDone) return null
  const n = s.keepRunCount ?? 0
  const note = s.keepRunNote ?? ''
  return {
    label: n > 0 ? `until done · ${n}` : 'until done',
    title:
      (note
        ? `${note}. `
        : 'Until done: it is sent on whenever it stops without DONE. ') +
      (n > 0 ? `Sent on ${n}× in this run (up to ${MAX_CONTINUES} or ${MAX_RUN_MS / 3_600_000} h).` : ''),
    stopped: stoppedNote(note)
  }
}
