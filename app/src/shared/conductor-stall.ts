/**
 * Stalled agents: a worker whose turn ended before its work was done, with nothing running and
 * nothing it waits on, gets a short "continue from where you stopped" from Superagent itself.
 *
 * Found on 2026-11-30: three agents sat at "Waiting · not finished" for minutes with nothing
 * running and the person had to notice. The keep-going keeper (conductor-keepgoing.ts) only reads
 * the words of a reply 2.5 s after a turn, and leaves a failed turn, a limit stop or an "unsure"
 * reply alone. This is the sweep behind it: about a minute after the turn, from the agent's real
 * state, not only its words.
 *
 * Careful about what is a stall. Real replays of that day (fixtures/stall-turns-2026-11-30.json)
 * show many "not finished" turns that were complete answers without a status line (numbers asked
 * for, "I didn't change the ticket."): pushing those is noise. A stall needs a sign the work was
 * cut: a failed or cut turn, open items on its own task list, or a reply that ends on what it is
 * doing next ("Checking which crops it hits.").
 *
 * Usage limits belong to the account switch (#184: agent.ts `carryOnAfterLimit`, conductor-tools
 * `checkMovedOffLimit`): it moves the chat and sends the instruction again. This only steps in
 * once that window has passed and nothing started, so it never sends a second message on top.
 */
import { endsMidWork, statusLine, waitsOnPerson } from './conductor-state'
import { NO_SELF_ANSWER } from './awaits-person'
import { NETWORK_WINDOW_MS, isNetworkFailure, networkRetryMs } from './network-failure'

/** A turn ended this long ago with nothing happening since: look at it. */
export const STALL_AFTER_MS = 60_000
/** After a usage-limit stop the account switch gets this long to restart the agent itself. */
export const LIMIT_GRACE_MS = 20_000
/** Only turns that ended this recently: after a restart, old idle agents are never woken. */
export const STALL_WINDOW_MS = 30 * 60_000
/** Resumes per run (a message from the person or Main starts a new run). */
export const MAX_STALL_RESUMES = 3
/** Resumed turns in a row that did nothing (no tool, or the same words) before it stops. */
export const MAX_STALL_STRIKES = 2
/** Revivals per agent in any rolling hour, whatever the run (the watchdog never hammers an agent). */
export const MAX_REVIVALS_PER_HOUR = 6
/** The pause before the next revival grows: 1 min, 2, 4, 8 (then stays at 8). */
export const stallBackoffMs = (resumes: number): number =>
  STALL_AFTER_MS * 2 ** Math.min(Math.max(0, resumes), 3)

/** Said on the card: "Carried on after an error, 2nd try" (1st try says no number). */
export function revivalNote(why: string, limit: boolean, network: boolean, n: number): string {
  const kind = limit
    ? 'a usage limit'
    : network
      ? 'a network outage'
      : /ended before it finished|without a report/.test(why)
        ? 'an error'
        : 'stopping early'
  const ord = n === 2 ? '2nd' : n === 3 ? '3rd' : `${n}th`
  return `Carried on after ${kind}${n > 1 ? `, ${ord} try` : ''}`
}

/** What Main is told when the watchdog gives up on an agent: a plain reason and its last words. */
export function giveUpMessage(name: string, note: string, lastWords: string): string {
  const last = plain(lastWords).slice(-240)
  return (
    `[Superagent] The agent "${name}" stopped and Superagent could not get it going: ${note}. ` +
    (last ? `Its last words: "${last}". ` : '') +
    'Read its last lines (conductor_inspect_session) and decide: send it on with a concrete fact or step, move it to another account if it hit a limit, restart it, or tell the person in one line if it is theirs. Superagent will not push it again until someone writes to it.'
  )
}

/** Waits that are someone else's, or outside the Mac: never pushed. */
export const NOT_OURS = new Set([
  'your answer',
  'a reply',
  'CI',
  'deploy',
  'review',
  'review fixes',
  'review unclear',
  'notarization',
  'later',
  'access',
  'your go',
  'your decision',
  'your check',
  'build slot',
  'CPU',
  'stopped',
  'Conductor nudge'
])
/** Waits on its own work on this Mac: a stall when nothing of it is still running. */
const OWN_WORK = new Set(['build', 'tests', 'e2e run', 'background task'])

export interface StallFacts {
  now: number
  /** When its last turn ended in this run of the app (null: not since launch). */
  endedAt: number | null
  /** That turn ended ok (false: failed, cut or interrupted). */
  ok: boolean
  /** The person (or Main) pressed Stop on it: theirs to restart. */
  stoppedByPerson: boolean
  /** Its last words in that turn. */
  reply: string
  /** Tools it ran in that turn. */
  tools: number
  working: boolean
  closed: boolean
  /** Its state now (shared/conductor-state.ts agentStatus) and the reason. */
  state: string
  why?: string
  /** A permission prompt or ask block is open: the person's. */
  needsPerson: boolean
  /** Live background tasks, Monitors or sub-agents. */
  background: number
  /** The keep-going keeper is about to look at it or just sent it on. */
  keeperPending: boolean
  /** Keep-going switched off for it on its card. */
  keepOff: boolean
  /** A state set by hand (person or Conductor) holds until its next turn. */
  handMarked: boolean
  /** Its spawn is held for the load, or it is queued for a build slot. */
  held: boolean
  /** Open items on its own task list (TodoWrite / TaskCreate), when it keeps one. */
  openTasks: number | null
  /** The turn ended on a usage-limit line. */
  endedOnLimit: boolean
  /** Every account is out: a timer resumes it at the reset (scheduleResume). */
  limitScheduled: boolean
  /** Settings say the person decides where a limited agent goes ("Ask"). */
  limitAsk: boolean
  /** The turn ended on the CLI's network error line (the Mac was offline): an outage, not a stall. */
  endedOnNetwork?: boolean
}

export interface StallRun {
  resumes: number
  strikes: number
  /** The fingerprint of the reply after our last resume. */
  lastPrint: string
  /** The last thing sent to it was our resume. */
  awaiting: boolean
  /** Said once that it stopped resuming. */
  gaveUp: boolean
  /** Tries in a row that met the network being down (backoff step; the caps never count them). */
  netTries: number
  /** When each revival went (the hourly cap). */
  stamps: number[]
}

export const freshStallRun = (): StallRun => ({
  resumes: 0,
  strikes: 0,
  lastPrint: '',
  awaiting: false,
  gaveUp: false,
  netTries: 0,
  stamps: []
})

export type StallDecision =
  | { act: 'resume'; text: string; why: string }
  /** Look again at this moment (ms). */
  | { act: 'wait'; at: number }
  | { act: 'stop'; note: string }
  | { act: 'none'; why: string }

function plain(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[`*_>#]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

const printOf = (reply: string): string =>
  plain(reply)
    .toLowerCase()
    .replace(/\d+/g, '#')
    .replace(/[^a-z#]+/g, ' ')
    .trim()
    .slice(-240)

/** The reply says it is not over, in its own words. */
const SAYS_UNFINISHED =
  /\b(?:next,? i(?:'ll| will)|i(?:'ll| will) (?:now|next|then)\b|still (?:need|have) to|not (?:yet )?(?:finished|done|complete)\b|not (?:proven|found|fixed|verified|confirmed) yet|haven'?t (?:yet )?(?:found|fixed|finished)\b|remaining (?:steps?|items?|work)|left to do|picking up where|continuing\b)/i

/** Its last sentence is its own next step ("After it, I'll add the packages and run the checks."), not an offer. */
function endsOnOwnNextStep(text: string): boolean {
  const last =
    text
      .split(/(?<=[.!?])\s+/)
      .filter(Boolean)
      .pop() ?? ''
  return (
    /\bi(?:'ll| will| am going to)\s+(?:now\s+|then\s+|next\s+)?(?:add|build|run|re-?run|fix|push|commit|test|check|verify|finish|install|write|update|wire|measure|capture|take|move|start|continue|carry on)\b/i.test(
      last
    ) && !/\b(?:if|when|once|as soon as|until|whenever|should you|want|like)\b|\?/i.test(last)
  )
}

/** A wait on its own work on this Mac (an install, a build, tests), not on CI, a person or a day. */
export function ownWorkWait(text: string): boolean {
  const t = plain(text).slice(-400)
  return (
    /\b(?:install|build|builds|tests?|test suite|e2e|vitest|playwright|typecheck|compile|archive|script|background|monitor|watcher|run|runs)\b/i.test(
      t
    ) &&
    !/\b(?:ci|github actions|pipelines?|deploy(?:ment|ing)?|rollout|review(?:er)?|reply|answer|approval|your go|you|the person|apple|app store|testflight|processing|colleague|routine|tomorrow|overnight|a day|hours?)\b/i.test(
      t
    )
  )
}

/** Why its last turn looks cut short, or null when it reads as a finished answer. */
export function cutShort(
  f: Pick<StallFacts, 'ok' | 'reply' | 'openTasks' | 'state' | 'why' | 'background'>
): string | null {
  const text = plain(f.reply)
  // Its own status line says where it stands. DONE and NEEDS YOU are never a stall; WAITING ON its
  // own install or build is one once nothing of it runs any more (#178, 2026-11-30: 30 minutes).
  const line = statusLine(f.reply)
  if (line) {
    if (line.state === 'waiting' && f.background === 0 && ownWorkWait(line.why))
      return 'you were waiting on your own run, and nothing of it is running any more'
    return null
  }
  if (!f.ok) return 'your last turn ended before it finished'
  if ((f.openTasks ?? 0) > 0)
    return `your task list still has ${f.openTasks} open item${f.openTasks === 1 ? '' : 's'}`
  if (!text) return 'your last turn ended without a report'
  if (
    f.state === 'waiting' &&
    f.background === 0 &&
    f.why &&
    (OWN_WORK.has(f.why) || (f.why === 'deploy' && ownWorkWait(f.reply)))
  )
    return `you were waiting on your own ${f.why}, and nothing of it is running any more`
  const tail = text.slice(-500)
  if (endsMidWork(tail)) return 'your last message says what you were about to do'
  if (SAYS_UNFINISHED.test(tail) || endsOnOwnNextStep(tail))
    return 'your last message says there is more to do'
  return null
}

/** What the agent is told. Opens with [Conductor] (system-notice.ts reads it as a resume). */
export function stallMessage(why: string, limit = false): string {
  return (
    `[Conductor] Continue from where you stopped: ${limit ? 'your turn was cut by a usage limit' : why}. ` +
    `Pick up your last step and finish the task. Stop only for a decision, a permission or access only the person can give (ask it as an ask block), and end with your status line. ${NO_SELF_ANSWER}`
  )
}

/**
 * The whole decision for one agent at one moment. Mutates nothing: `noteResumed` and `afterTurn`
 * keep the run.
 */
export function stallDecision(f: StallFacts, run: StallRun): StallDecision {
  if (f.closed) return { act: 'none', why: 'closed' }
  if (f.working) return { act: 'none', why: 'working' }
  if (f.endedAt == null) return { act: 'none', why: 'no turn ended since launch' }
  if (f.now - f.endedAt > (f.endedOnNetwork ? NETWORK_WINDOW_MS : STALL_WINDOW_MS))
    return { act: 'none', why: 'too long ago' }
  if (f.stoppedByPerson) return { act: 'none', why: 'stopped by the person' }
  if (f.keepOff) return { act: 'none', why: 'keep-going is off' }
  if (f.handMarked) return { act: 'none', why: 'state set by hand' }
  if (f.needsPerson) return { act: 'none', why: 'needs the person' }
  // The Mac was offline: nothing the agent did was wrong. Try again with a growing pause until the
  // network is back; none of it counts against the caps below (2026-12-11, #243: three nudges went
  // into a dead network, the caps were gone when it came back, and nobody looked for 6 hours).
  if (f.endedOnNetwork && !f.endedOnLimit) {
    const at = f.endedAt + networkRetryMs(run.netTries)
    if (f.now < at) return { act: 'wait', at }
    return {
      act: 'resume',
      text: stallMessage('your last turn was cut by a network outage, and the Mac is back online'),
      why: 'your last turn was cut by a network outage'
    }
  }
  // Its background work or the load may end without a new turn: look again then.
  if (f.background > 0 || f.held || f.keeperPending) return { act: 'wait', at: f.now + 30_000 }
  if (run.gaveUp) return { act: 'none', why: 'already gave up on it' }

  if (f.endedOnLimit) {
    if (f.limitAsk) return { act: 'none', why: 'the person picks the account' }
    if (f.limitScheduled) return { act: 'none', why: 'resumes at the limit reset' }
    // The switch moves it and sends again; step in only if nothing started in its window.
    if (f.now - f.endedAt < LIMIT_GRACE_MS) return { act: 'wait', at: f.endedAt + LIMIT_GRACE_MS }
  } else {
    if (f.state !== 'waiting' && f.state !== 'idle') return { act: 'none', why: `state ${f.state}` }
    // "deploy" is also what "waiting for the release app build" reads as: its own build is ours.
    if (
      f.why &&
      (NOT_OURS.has(f.why) || waitsOnPerson(f.why)) &&
      !(f.why === 'deploy' && ownWorkWait(f.reply))
    )
      return { act: 'none', why: `waits on ${f.why}` }
  }

  const why = f.endedOnLimit ? 'your turn was cut by a usage limit' : cutShort(f)
  if (!why) return { act: 'none', why: 'reads as a finished answer' }
  if (!f.endedOnLimit && f.now - f.endedAt < STALL_AFTER_MS)
    return { act: 'wait', at: f.endedAt + STALL_AFTER_MS }
  const recent = run.stamps.filter((t) => f.now - t < 3_600_000)
  if (recent.length >= MAX_REVIVALS_PER_HOUR) return { act: 'wait', at: recent[0] + 3_600_000 }

  if (run.strikes >= MAX_STALL_STRIKES)
    return { act: 'stop', note: 'it kept stopping without getting anywhere after being resumed' }
  if (run.resumes >= MAX_STALL_RESUMES)
    return { act: 'stop', note: `it was resumed ${MAX_STALL_RESUMES} times and stopped again` }
  return { act: 'resume', text: stallMessage(why, f.endedOnLimit), why }
}

/** A turn ended: if it answered our resume, did it get anywhere? */
export function afterTurn(run: StallRun, turn: { tools: number; reply: string }): void {
  const print = printOf(turn.reply)
  if (isNetworkFailure(turn.reply)) {
    // The network was down: a try that met it is neither a strike nor a resume that did nothing.
    if (run.awaiting) {
      run.resumes = Math.max(0, run.resumes - 1)
      run.netTries += 1
    }
    run.awaiting = false
    return
  }
  run.netTries = 0
  if (run.awaiting) {
    const stuck = turn.tools === 0 || (print !== '' && print === run.lastPrint)
    run.strikes = stuck ? run.strikes + 1 : 0
    run.lastPrint = print
  }
  run.awaiting = false
}

export function noteResumed(run: StallRun, now = Date.now()): void {
  run.stamps = [...run.stamps.filter((t) => now - t < 3_600_000), now]
  run.resumes += 1
  run.awaiting = true
}
