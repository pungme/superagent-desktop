import { isKnownIncognito } from './incognito-ids'
import { EventEmitter } from 'events'
import { ipcMain } from 'electron'
import { agentBus, findSessionByChat, sendToAgent } from './agent'
import { isGenerating, logBus, record } from './companion/log'
import { getChat, kvDel, kvGet, kvSet } from './store'
import { broadcastToWindows } from './util'
import {
  DEFAULT_LOOP_ROUND_GAP_MS,
  LOOP_USAGE,
  MAX_LOOP_ROUND_GAP_MS,
  SELF_PACE_NOTE,
  LOOP_STOP_NOTE,
  humanInterval,
  parseLoopCmd,
  quietGapMs
} from '../shared/loop'
import type { WireLoop } from '../shared/companion-protocol'

/**
 * The in-chat /loop, owned here rather than by a chat's window.
 *
 * It used to live inside the chat view, which meant the phone never knew a
 * loop was running (nor could stop or start one), and a loop died the moment
 * its chat view was unmounted. One loop per chat, kept on the Mac: the window
 * and every paired phone read the same state and either can stop it.
 */

interface Loop extends WireLoop {
  chatId: string
  paused: boolean
  /** The pending next round (continuous) or the ticking interval. */
  timer: ReturnType<typeof setTimeout> | ReturnType<typeof setInterval> | null
  /** Retry or watchdog for the round in flight; see fire(). */
  guard: ReturnType<typeof setTimeout> | null
  roundStart: number
  /** When an interval loop's clock started; its ticks fall on multiples from here. */
  startedAt: number
  /** Delivered, but no turn has started for it yet. */
  awaiting: boolean
  /** The model's own loop_wait for the round in progress, if it called one. */
  requestedGapMs: number | null
  quiet: number
  needsUser: boolean
  /** The agent said this round found nothing to do (loop_idle). */
  quietThisRound: boolean
  /** An interval loop sits out its ticks until then, after quiet rounds. */
  quietUntil: number
  /** Rounds in a row that could not be handed to an agent at all. */
  failures: number
}

const loops = new Map<string, Loop>()

/** 'changed' (chatId) — the companion re-sends its chat list on it. */
export const loopsBus = new EventEmitter()

/** How long a window has to claim a round before another path takes it. */
const OFFER_MS = 1000
/** A round that was handed over but never started a turn is retried after this. */
const WATCHDOG_MS = 45_000
/** A window whose agent is mid-restart asked us to hold the round; try again after this. */
const BUSY_RETRY_MS = 5000
/** No agent could be started for the round: try again after this, a few times. */
const FAILED_RETRY_MS = 30_000
const MAX_FAILURES = 3

export function loopFor(chatId: string): WireLoop | null {
  const l = loops.get(chatId)
  return l
    ? {
        prompt: l.prompt,
        intervalMs: l.intervalMs,
        count: l.count,
        nextAt: l.nextAt,
        paused: l.paused,
        quiet: l.quiet,
        needsUser: l.needsUser
      }
    : null
}

function changed(chatId: string): void {
  broadcastToWindows('loops:changed', { chatId, loop: loopFor(chatId) })
  loopsBus.emit('changed', chatId)
}

function clearTimers(l: Loop): void {
  if (l.timer) {
    clearTimeout(l.timer as ReturnType<typeof setTimeout>)
    clearInterval(l.timer as ReturnType<typeof setInterval>)
  }
  if (l.guard) clearTimeout(l.guard)
  l.timer = null
  l.guard = null
}

/**
 * Starts the agent for a chat nobody has open — the phone's own send path.
 * Registered by the companion (see rpc.ts) to keep this module free of it.
 */
let sendUnattended: ((chatId: string, text: string) => Promise<boolean>) | null = null
export function setUnattendedSend(fn: (chatId: string, text: string) => Promise<boolean>): void {
  sendUnattended = fn
}

const offers = new Map<string, (answer: 'taken' | 'busy') => void>()

/**
 * Ask the window showing this chat to send the round as if it had been typed —
 * it keeps its own agent, recap and retry logic that way. 'none' when no window
 * has the chat open.
 */
function offerToWindow(chatId: string, text: string): Promise<'taken' | 'busy' | 'none'> {
  const nonce = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      offers.delete(nonce)
      resolve('none')
    }, OFFER_MS)
    offers.set(nonce, (answer) => {
      clearTimeout(timer)
      offers.delete(nonce)
      resolve(answer)
    })
    broadcastToWindows('loops:round', { chatId, text, nonce })
  })
}

async function deliver(chatId: string, text: string): Promise<'sent' | 'busy' | 'failed'> {
  const offered = await offerToWindow(chatId, text)
  if (offered === 'taken') return 'sent'
  if (offered === 'busy') return 'busy'
  // Stopped while the windows were asked.
  if (!loops.has(chatId)) return 'failed'
  // No window has it open. A live agent (started from the phone, or one whose
  // window closed) takes it directly; otherwise start one the way the phone does.
  const s = findSessionByChat(chatId)
  if (s && sendToAgent(s.id, text, [], { from: 'desktop', notifyOwner: true })) return 'sent'
  if (s) return 'busy'
  return (await sendUnattended?.(chatId, text)) ? 'sent' : 'failed'
}

function stopWith(chatId: string, notice: string): void {
  if (!loops.has(chatId)) return
  stopLoop(chatId)
  if (getChat(chatId)) record(chatId, { kind: 'notice', text: notice })
}

/** Run one round now: bump the count, hand the prompt over, watch that it started. */
async function fire(l: Loop): Promise<void> {
  if (loops.get(l.chatId) !== l || l.paused) return
  if (!getChat(l.chatId)) {
    stopLoop(l.chatId)
    return
  }
  l.count++
  l.nextAt = nextTick(l)
  l.roundStart = Date.now()
  l.requestedGapMs = null
  l.quietThisRound = false
  l.awaiting = true
  changed(l.chatId)
  const text = l.prompt + (l.intervalMs === null ? SELF_PACE_NOTE : LOOP_STOP_NOTE)
  const result = await deliver(l.chatId, text)
  if (loops.get(l.chatId) !== l) return
  if (result === 'failed' && ++l.failures >= MAX_FAILURES) {
    stopWith(l.chatId, '⏹ Loop stopped: the agent for this chat could not be started.')
    return
  }
  if (result === 'sent') l.failures = 0
  if (result !== 'sent') {
    // Not sent: give the count back and try again shortly.
    l.count--
    l.awaiting = false
    changed(l.chatId)
    if (l.guard) clearTimeout(l.guard)
    l.guard = setTimeout(
      () => {
        l.guard = null
        if (l.intervalMs === null || result === 'failed') void fire(l)
      },
      result === 'failed' ? FAILED_RETRY_MS : BUSY_RETRY_MS
    )
    return
  }
  // Handed over. If no turn ever starts for it (a send that got dropped), a
  // continuous loop would wait forever for a turn end, so move on regardless.
  if (l.guard) clearTimeout(l.guard)
  l.guard = setTimeout(() => {
    l.guard = null
    if (loops.get(l.chatId) === l && l.awaiting && !isGenerating(l.chatId)) {
      l.awaiting = false
      scheduleNext(l)
    }
  }, WATCHDOG_MS)
}

/** An interval loop's next tick; null for a continuous one (it has no clock). */
function nextTick(l: Loop): number | null {
  if (l.intervalMs === null) return null
  // The first tick after now, or after the quiet wait when that is later.
  const from = Math.max(Date.now(), l.quietUntil - 1)
  const n = Math.floor((from - l.startedAt) / l.intervalMs) + 1
  return l.startedAt + n * l.intervalMs
}

/** Continuous loops: the round is done, so queue the next after its gap. */
function scheduleNext(l: Loop): void {
  if (l.intervalMs !== null || l.timer || l.paused) return
  // loop_wait, if the model called it this round, sets the target gap;
  // otherwise it's the same floor a bare ScheduleWakeup call would hit. Only
  // wait out what's left of it — a round that spent real time working never
  // waits twice.
  // Rounds that found nothing to do wait longer each time (see quietGapMs),
  // counted from the end of the round rather than its start.
  const quiet = quietGapMs(l.quiet)
  const target = l.requestedGapMs ?? DEFAULT_LOOP_ROUND_GAP_MS
  const delay = Math.max(900, target - (Date.now() - l.roundStart), quiet)
  l.nextAt = Date.now() + delay
  l.timer = setTimeout(() => {
    l.timer = null
    // A turn someone else started is still running; its end schedules us again.
    if (isGenerating(l.chatId)) {
      l.nextAt = null
      changed(l.chatId)
      return
    }
    void fire(l)
  }, delay)
  changed(l.chatId)
}

export function startLoop(chatId: string, prompt: string, intervalMs: number | null): void {
  stopLoop(chatId)
  const l: Loop = {
    chatId,
    prompt,
    intervalMs,
    count: 0,
    nextAt: null,
    paused: false,
    timer: null,
    guard: null,
    roundStart: 0,
    startedAt: Date.now(),
    awaiting: false,
    requestedGapMs: null,
    quiet: 0,
    needsUser: false,
    quietThisRound: false,
    quietUntil: 0,
    failures: 0
  }
  loops.set(chatId, l)
  if (intervalMs !== null) {
    l.timer = setInterval(() => {
      if (l.paused) return
      // Skip a tick while a turn is still running, so runs don't pile up, and
      // while sitting out quiet rounds.
      if (isGenerating(chatId) || Date.now() < l.quietUntil) {
        l.nextAt = nextTick(l)
        changed(chatId)
        return
      }
      void fire(l)
    }, intervalMs)
  }
  void fire(l)
}

/**
 * Hold a loop, or let it go on. Pausing lets the round in flight finish and
 * starts no new one; the count, the prompt and an interval's clock are kept.
 */
export function pauseLoop(chatId: string, paused: boolean): boolean {
  const l = loops.get(chatId)
  if (!l) return false
  if (l.paused === paused) return true
  l.paused = paused
  if (!paused) l.needsUser = false
  if (paused) {
    // A continuous loop's pending round; an interval's clock keeps ticking and
    // skips while held, so it resumes on the beat it always had.
    if (l.intervalMs === null && l.timer) {
      clearTimeout(l.timer as ReturnType<typeof setTimeout>)
      l.timer = null
    }
    l.nextAt = null
    changed(chatId)
    return true
  }
  if (l.intervalMs !== null) {
    l.nextAt = nextTick(l)
    changed(chatId)
  } else if (!isGenerating(chatId) && !l.awaiting) {
    // Nothing running: pick up where it left off. A turn still running
    // schedules the next round itself when it ends.
    scheduleNext(l)
  } else {
    changed(chatId)
  }
  return true
}

export function stopLoop(chatId: string): boolean {
  const l = loops.get(chatId)
  if (!l) return false
  clearTimers(l)
  loops.delete(chatId)
  changed(chatId)
  return true
}

/**
 * A typed `/loop …` from any device. Returns what to tell the person — the
 * window shows it as a system line; the phone gets it as a notice.
 */
export function loopCommand(chatId: string, text: string): string | null {
  const cmd = parseLoopCmd(text)
  if (!cmd) return null
  if (cmd.kind === 'usage') return LOOP_USAGE
  if (cmd.kind === 'stop') {
    return stopLoop(chatId) ? '⏹ Loop stopped.' : 'No loop is running in this chat.'
  }
  if (cmd.kind === 'pause') {
    return pauseLoop(chatId, true)
      ? '⏸ Loop paused. `/loop resume` continues it.'
      : 'No loop is running in this chat.'
  }
  if (cmd.kind === 'resume') {
    return pauseLoop(chatId, false) ? '▶ Loop resumed.' : 'No loop is running in this chat.'
  }
  if (!cmd.prompt) return LOOP_USAGE
  startLoop(chatId, cmd.prompt, cmd.intervalMs)
  return cmd.intervalMs
    ? `🔁 Looping every ${humanInterval(cmd.intervalMs)}: “${cmd.prompt}”. Stop anytime.`
    : `🔁 Looping: “${cmd.prompt}” — self-paced: the agent decides when each next round runs. Stop anytime.`
}

/**
 * The agent saying a round had nothing in it (mcp.ts loop_idle).
 *
 * A loop runs until the user stops it. The agent could end one for a while
 * (loop_stop), and ended them far too readily: asked to keep improving
 * something, it finished its own list in a round or two and stopped. Rewording
 * the instruction did not hold. So the agent no longer decides whether the loop
 * goes on, only whether this round did anything, and the loop answers a quiet
 * round by waiting longer before the next: it never ends by itself and never
 * hammers an agent that has nothing to do.
 *
 * `needsUser` is the other honest reason for a round to do nothing: it cannot
 * move without the person. Then the loop is held until they write.
 */
export function agentIdleLoop(
  chatId: string,
  reason: string,
  needsUser: boolean
): { state: 'none' } | { state: 'needs-user' } | { state: 'quiet'; nextInMs: number } {
  const l = loops.get(chatId)
  if (!l) return { state: 'none' }
  const why = reason.trim().replace(/\s+/g, ' ').slice(0, 300)
  if (needsUser) {
    pauseLoop(chatId, true)
    l.needsUser = true
    changed(chatId)
    record(chatId, {
      kind: 'notice',
      text: `⏸ The loop is waiting for you${why ? `: ${why}` : '.'} It carries on when you reply.`
    })
    return { state: 'needs-user' }
  }
  if (!l.quietThisRound) {
    l.quietThisRound = true
    l.quiet++
    changed(chatId)
  }
  return { state: 'quiet', nextInMs: Math.max(quietGapMs(l.quiet), l.intervalMs ?? 0) }
}

/** Whether a message in a looping chat is one of the loop's own rounds. */
function isRound(l: Loop, text: string): boolean {
  return text.startsWith(l.prompt) && text.slice(l.prompt.length).trimStart().startsWith('(/loop')
}

/**
 * The person wrote in a looping chat: there is something new to work with, so
 * the loop goes back to its short wait, and one that was held for them goes on.
 */
function userSpoke(l: Loop): void {
  l.quiet = 0
  l.quietUntil = 0
  l.quietThisRound = false
  // A long wait already on the clock was set for a chat with nothing in it.
  // Drop it; the end of the turn this message starts sets the next round.
  if (l.intervalMs === null && l.timer) {
    clearTimeout(l.timer as ReturnType<typeof setTimeout>)
    l.timer = null
    l.nextAt = null
  }
  if (l.needsUser) {
    // Their message starts a turn, and its end sets the next round. The wait
    // set here is only for a message that never becomes one.
    l.roundStart = Date.now()
    pauseLoop(l.chatId, false)
  } else changed(l.chatId)
}

/** The model's loop_wait call (mcp.ts): the gap before this chat's next round. */
/**
 * Which loop, if any, the wait applies to — the agent is told plainly, because
 * after the user stopped a loop it kept calling loop_wait from memory, was told
 * "Next round in 360s", and promised the user a round that was never coming.
 */
export function requestLoopWait(
  chatId: string,
  delaySeconds: number
): 'set' | 'none' | 'paused' | 'interval' {
  const l = loops.get(chatId)
  if (!l) return 'none'
  if (l.intervalMs !== null) return 'interval'
  l.requestedGapMs = Math.min(
    MAX_LOOP_ROUND_GAP_MS,
    Math.max(DEFAULT_LOOP_ROUND_GAP_MS, delaySeconds * 1000)
  )
  return l.paused ? 'paused' : 'set'
}

let wired = false
export function registerLoops(): void {
  if (wired) return
  wired = true
  logBus.on('busy', ({ chatId }: { chatId?: string }) => {
    const l = chatId ? loops.get(chatId) : undefined
    if (!l) return
    if (isGenerating(l.chatId)) {
      l.awaiting = false
      return
    }
    // The turn is over. A round that did something ends a run of quiet ones.
    if (l.quietThisRound) {
      if (l.intervalMs !== null) l.quietUntil = Date.now() + quietGapMs(l.quiet)
    } else if (l.quiet > 0) {
      l.quiet = 0
      l.quietUntil = 0
    }
    l.quietThisRound = false
    if (l.intervalMs !== null) {
      l.nextAt = l.paused ? null : nextTick(l)
      changed(l.chatId)
    }
    scheduleNext(l)
  })
  agentBus.on('user', ({ chatId, text }: { chatId?: string; text?: string }) => {
    const l = chatId ? loops.get(chatId) : undefined
    if (l && typeof text === 'string' && !isRound(l, text)) userSpoke(l)
  })
  // Stopping the agent mid-turn is taking over: the loop ends with it, rather
  // than silently never firing again.
  agentBus.on('interrupted', ({ chatId }: { chatId?: string }) => {
    if (chatId) stopWith(chatId, '⏹ Loop stopped: the agent was interrupted.')
  })
  // Between two runs (an account switch) the phone's and the dot's Stop has no turn to interrupt.
  agentBus.on('stopped-idle', ({ chatId }: { chatId?: string }) => {
    if (chatId) stopWith(chatId, '⏹ Loop stopped.')
  })
  ipcMain.handle('loops:command', (_e, chatId: string, text: string) => loopCommand(chatId, text))
  ipcMain.handle('loops:stop', (_e, chatId: string) => stopLoop(chatId))
  ipcMain.handle('loops:pause', (_e, chatId: string, paused: boolean) =>
    pauseLoop(chatId, Boolean(paused))
  )
  ipcMain.handle('loops:get', (_e, chatId: string) => loopFor(chatId))
  ipcMain.on('loops:round-reply', (_e, nonce: string, answer: 'taken' | 'busy') =>
    offers.get(nonce)?.(answer)
  )
}

/**
 * Loops across an update. The updater writes the running loops down just before it quits
 * (`saveLoopsForUpdate`); the next start brings them back (`restoreLoopsAfterUpdate`) with their
 * prompt, interval, round count and paused state. A chat that is being told to carry on does not
 * get a round on top of that: its loop waits for that turn to end, like any other round.
 */
const SAVED_KEY = 'loopsAfterUpdate'
const SAVED_MAX_AGE_MS = 30 * 60_000

interface SavedLoop {
  chatId: string
  prompt: string
  intervalMs: number | null
  count: number
  paused: boolean
  quiet: number
}

export function saveLoopsForUpdate(now = Date.now()): number {
  const saved: SavedLoop[] = [...loops.values()].filter((l) => !isKnownIncognito(l.chatId)).map((l) => ({
    chatId: l.chatId,
    prompt: l.prompt,
    intervalMs: l.intervalMs,
    count: l.count,
    paused: l.paused,
    quiet: l.quiet
  }))
  if (saved.length) kvSet(SAVED_KEY, JSON.stringify({ at: now, saved }))
  return saved.length
}

export function restoreLoopsAfterUpdate(resumedChats: string[], now = Date.now()): string[] {
  const raw = kvGet(SAVED_KEY)
  if (!raw) return []
  kvDel(SAVED_KEY)
  let saved: SavedLoop[] = []
  try {
    const v = JSON.parse(raw) as { at?: number; saved?: SavedLoop[] }
    if (typeof v.at !== 'number' || now - v.at > SAVED_MAX_AGE_MS || !Array.isArray(v.saved))
      return []
    saved = v.saved
  } catch {
    return []
  }
  const back: string[] = []
  for (const sv of saved) {
    if (typeof sv.chatId !== 'string' || typeof sv.prompt !== 'string' || !getChat(sv.chatId))
      continue
    if (loops.has(sv.chatId)) continue
    const l: Loop = {
      chatId: sv.chatId,
      prompt: sv.prompt,
      intervalMs: sv.intervalMs,
      count: Number(sv.count) || 0,
      nextAt: null,
      paused: sv.paused === true,
      timer: null,
      guard: null,
      roundStart: now,
      startedAt: now,
      awaiting: false,
      requestedGapMs: null,
      quiet: Number(sv.quiet) || 0,
      needsUser: false,
      quietThisRound: false,
      quietUntil: 0,
      failures: 0
    }
    loops.set(l.chatId, l)
    if (l.intervalMs !== null) {
      l.timer = setInterval(() => {
        if (l.paused) return
        if (isGenerating(l.chatId) || Date.now() < l.quietUntil) {
          l.nextAt = nextTick(l)
          changed(l.chatId)
          return
        }
        void fire(l)
      }, l.intervalMs)
      l.nextAt = l.paused ? null : nextTick(l)
    }
    if (resumedChats.includes(l.chatId)) {
      // It is being told to carry on: that turn's end schedules the next round. If no turn ever
      // starts for it, do not wait for ever.
      l.awaiting = true
      l.guard = setTimeout(() => {
        l.guard = null
        if (loops.get(l.chatId) === l && l.awaiting && !isGenerating(l.chatId)) {
          l.awaiting = false
          scheduleNext(l)
        }
      }, WATCHDOG_MS * 2)
    } else if (l.intervalMs === null) {
      scheduleNext(l)
    }
    changed(l.chatId)
    back.push(l.chatId)
  }
  return back
}

/** For tests. */
export function _resetLoopsForTests(): void {
  for (const id of [...loops.keys()]) stopLoop(id)
  offers.clear()
}
