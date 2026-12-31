/**
 * "Until done": an opt-in mode of any chat (Settings under the message box), an agent (its menu, its
 * header) or a Conductor's Main. Off by default. Began as "Keep going until done" for agents only
 * (2026-12-11, "Do we have persistent run feature?"); since 2026-12-27 it is also what the panel's
 * "Keep going" row switches ("lets have it as a mode"), whose own six-round loop is gone.
 * While it is on, a chat is sent on whenever its turn ends without an honest DONE: a stall, a cut
 * or failed turn, a usage limit (after the account switch had its window), a quiet "want me to
 * continue?" or "next I'll…", a lost process, an app restart. It holds back when it recognises
 * that the next step is the person's (persons-turn.ts: a question, a denial, a release / deploy / merge
 * / mail / ticket / payment go). That reading of words can miss one, so it is a courtesy, not a gate:
 * the mode only sends words, those say they are no go, and what an action needs is decided where the
 * action runs (docs/agent-notes/conductor/keep-going-until-done.md, "Where an action is authorized"). And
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
import { doneVerdict, DONE_BY_TOOL, statusLine } from './conductor-state'
import { DENIED_WHY, onlyAsksToGoOn, personsReason, RISKY } from './persons-turn'
import { IN_DECISION_CARD } from './decisions'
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
  /** The person said no to a permission in its last turn, or nobody answered it. */
  denied?: boolean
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

/** Its reply itself says there is more to do: what turning the mode on in an idle chat looks for. */
export function saysMoreToDo(reply: string): boolean {
  const tail = plain(reply).slice(-400)
  if (!tail || statusLine(reply)?.state === 'done' || personsReason({ reply, needsPerson: false })) return false
  return NEXT.test(tail) || onlyAsksToGoOn(reply)
}

/** The person's Stop, written at once: a quit right after it must not lose it. */
export const STOPPED_NOTE = 'Stopped by you'

/** The note of a run held by a no. */
export const DENIED_NOTE = `Waiting for you: ${DENIED_WHY}`

/** How the note of a run stopped for lack of progress opens (a restart does not try it again). */
export const NO_PROGRESS_NOTE = 'Stopped, no progress:'

/** What the agent is told. Opens with [Conductor] (system-notice.ts reads it as a resume). */
export function continueMessage(why: string): string {
  return (
    `[Conductor] Keep going until the task is done: ${why}. ` +
    `Pick up your last step and finish the whole task. ` +
    `This message is not a go and answers no question: it allows nothing the person has not allowed. ` +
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
    `Look at where they stand and take the next step now: read check results, send on what a finished dependency unblocks, get failed checks fixed. ` +
    `Where the person already gave a go for exactly this step, act on it and do not ask for it again. This message is not a go: ` +
    `a release, deploy, merge, delete, mail, ticket or payment they have not allowed, a permission and any question an agent asks them stay theirs. An agent's ask block ${IN_DECISION_CARD}. ` +
    `When nothing is left for you to do now, end with DONE, or WAITING ON <what>. ${NO_SELF_ANSWER}`
  )
}

const NEXT_OWN = /\b(?:(?:next|then|after that),? i(?:'ll| will| am going to|'m going to)|i(?:'ll| will) (?:now|next|then))\b/i
/** What Main says it is about to do ("I will start the second agent.", "Sending it back now."). */
const MAINS_NEXT =
  /\bi(?:'ll| will|'m going to| am going to) (?!(?:be|wait|report|tell|let you|keep|stay)\b)|(?:^|[.!?]\s+)(?!(?:every|no|any|some)thing\b)\w+ing\b[^.?!]{0,60}\bnow\b/i
/** A step that is the person's, in the words of a report on what is left ("not merged yet"). */
const LEFT_TO_THEM = /\b(?:deployed|merged|released|published|shipped|pushed|sent|paid|refunded|deleted|migrated|approv\w*|merge|go)\b/i

/**
 * What takes a DONE back, or null for an honest one. Only its own DONE line ("DONE, except …"), a next
 * step it announces or a question: a report that merely names what is not in it ("Not deployed yet.",
 * "The e2e could not run here.") is finished, and must never be sent on to do exactly that.
 */
function openAfterDone(reply: string): { why: string; ready: boolean } | null {
  if (reply.trimEnd().endsWith(DONE_BY_TOOL)) return null
  const lines = reply.replace(/[*_`>#]+/g, '').split('\n').map((l) => l.trim()).filter(Boolean)
  const at = lines.findLastIndex((l) => /^(?:status\s*[:-]\s*)?done\b/i.test(l))
  const rest = /^(?:status\s*[:-]\s*)?done\b[^a-z0-9]*(.*)$/i.exec(lines[at] ?? '')?.[1] ?? ''
  if (!/\b(?:nothing|none|no)\b/i.test(rest) && /\b(?:except|but|apart from|other than|pending|not yet|missing|still (?:to|needs?|open|missing)|waiting (?:for|on)|until)\b/i.test(rest))
    return { why: rest.slice(0, 120), ready: false }
  const body = lines.filter((_, i) => i !== at).join(' ')
  if (NEXT_OWN.test(`${body.slice(-400)} ${rest}`)) return { why: 'its next step', ready: false }
  const v = doneVerdict(reply)
  if (v?.state === 'ready') return { why: v.why, ready: true }
  return v && /^asks you\b/.test(v.why) ? { why: v.why, ready: false } : null
}

/** A prompt that is this mode's own message: not a word of the person, whatever it is folded with. */
export function isUntilDoneMessage(text: string): boolean {
  return /\[Conductor\] Keep going until the task is done:|\[Superagent\] Until done is on in this chat:/.test(text)
}

/** Why a turn that ended without DONE is sent on, in the agent's own terms. */
function whyContinue(f: PersistFacts): string {
  if (f.endedOnLimit) return 'your turn was cut by a usage limit'
  if (f.endedOnNetwork) return 'your last turn was cut by a network outage, and the Mac is back online'
  if (!f.ok) return 'your last turn ended before it finished'
  const text = plain(f.reply)
  if (!text) return 'your last turn ended without a report'
  const tail = text.slice(-400)
  if (OFFER.test(tail) && !RISKY.test(tail) && /\?\s*$|continue|proceed|go ahead/i.test(tail))
    return 'you stopped to ask whether to go on'
  if (NEXT.test(tail)) return 'your last message says there is more to do'
  return 'your last turn ended without a DONE status'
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
  // A limit's or an outage's text is the CLI's own: no words of the agent to read.
  const cut = !f.ok || f.endedOnLimit || f.endedOnNetwork
  const line = f.endedOnLimit || f.endedOnNetwork ? null : statusLine(f.reply)
  const left = line?.state === 'done' ? openAfterDone(f.reply) : null
  const mine = (why: string): PersistDecision => ({ act: 'none', why, note: `Waiting for you: ${why}` })
  const structural = personsReason({ reply: '', needsPerson: f.needsPerson })
  if (structural) return mine(structural)

  // An honest end: its own status line says DONE or READY TO CHECK. Nothing in its report changes that.
  if (openRequestIn(f.reply) === null && !f.handMarked) {
    if (line?.state === 'done' && !left) return { act: 'stop', note: 'It reported DONE', final: true }
    if (line?.state === 'ready' || left?.ready) return { act: 'stop', note: 'It is ready for your check', final: true }
  }
  // What only the person can give: never a continue on top of it.
  const person = personsReason(f.endedOnLimit || f.endedOnNetwork ? { ...f, reply: '' } : f)
  if (person) return mine(person)
  if (left && /^asks you\b/.test(left.why)) return mine('it asked you a question')
  if (left && (RISKY.test(left.why) || LEFT_TO_THEM.test(left.why)))
    return mine(`it is done but for a step that needs your go (${left.why})`)
  if (f.handMarked) return { act: 'none', why: 'state set by hand' }

  // Main follows its agents: their reports wake it, so nothing is sent while they work.
  if (f.main && !cut) {
    if (f.main.working > 0)
      return {
        act: 'none',
        why: 'its agents are working',
        note: `Waiting: ${f.main.working} ${f.main.working === 1 ? 'agent is' : 'agents are'} working and will report here`
      }
    // Its own next step is work left too, with no agent open for it yet.
    const tail = plain(f.reply).slice(-400)
    if (f.main.open === 0 && !left && !NEXT.test(tail) && !MAINS_NEXT.test(tail))
      return { act: 'stop', note: 'Nothing is left for its agents to do', final: true }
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
    const why = whyContinue(f)
    return { act: 'continue', text: words(f, why), why }
  }

  const pause = waits
    ? WAIT_LOOK_MS * 2 ** Math.min(run.idleStrikes, 3)
    : backoffMs(run.count, run.idleStrikes)
  const at = Math.max(f.endedAt, run.lastSentAt) + pause * (f.backoffScale ?? 1)
  if (f.now < at) return { act: 'wait', at, why: waits ? `it waits on ${line.why}` : 'backoff' }
  const why = waits
    ? `you said you wait on ${line.why}. Look once whether that happened; if not, say WAITING ON it again`
    : left
      ? `you wrote DONE, but your report says there is more to do: ${left.why}`
      : whyContinue(f)
  return { act: 'continue', text: words(f, why), why }
}

const words = (f: PersistFacts, why: string): string =>
  f.main ? mainContinueMessage(why, f.main.open) : continueMessage(why)

/** Text this long, and new, is work even with no tool used (a chapter, a plan); a status line is not. */
const REAL_TEXT = 400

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
  const stuck = same || (turn.tools === 0 && plain(turn.reply).length < REAL_TEXT)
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

/** The limits in words. Only Claude says what a turn costs, so only there is a cost limit promised. */
export const limitsText = (costKnown: boolean): string =>
  costKnown
    ? `${MAX_CONTINUES} times, ${MAX_RUN_MS / 3_600_000} hours, $${COST_ASK_USD}`
    : `${MAX_CONTINUES} times, ${MAX_RUN_MS / 3_600_000} hours`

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
