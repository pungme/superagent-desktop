import {
  afterTurn,
  freshStallRun,
  noteResumed,
  stallDecision,
  type StallDecision,
  type StallFacts,
  type StallRun
} from '../shared/conductor-stall'
import { isNetworkFailure } from '../shared/network-failure'

/**
 * Resumes stalled workers (shared/conductor-stall.ts has the rules). Watches each worker's turns:
 * when one ends, it looks again after a minute (20 s after a usage-limit stop, the account
 * switch's window) and, if the agent is still idle with its work cut short and nothing it waits
 * on, sends "[Conductor] Continue from where you stopped…". Capped per run, stops on loops, and
 * quiet: the agent's card shows it (the "nudged" chip); Main is not woken for it.
 *
 * No Electron and no store import: a unit test drives it with fake timers and fake facts.
 */

/** What the app knows about a worker right now (null: not a Conductor worker). */
export type LiveFacts = Omit<
  StallFacts,
  'now' | 'endedAt' | 'ok' | 'reply' | 'tools' | 'stoppedByPerson' | 'endedOnLimit'
>

export interface StallDeps {
  now: () => number
  facts: (chatId: string) => LiveFacts | null
  /** Deliver a notice to the worker (marked as Superagent's, not the person's). */
  send: (chatId: string, text: string) => Promise<{ ok: boolean }>
  /** The person (or Main) stopped this chat a moment ago. */
  stopped: (chatId: string) => boolean
  /** The reply is the CLI's usage-limit line. */
  isLimitText: (text: string) => boolean
  /** It was sent on: count it on its card. */
  resumed?: (chatId: string, why: string) => void
  /** It stopped being resumed: a quiet note on its card (never a message to Main). */
  gaveUp?: (chatId: string, note: string) => void
  /** Log a decision (agent-log). */
  log?: (chatId: string, what: string) => void
  /**
   * There is room for this agent to work (the ceiling, memory and the Mac's load: conductor-load `roomNow`). No room: the
   * resume waits ROOM_RETRY_MS at a time, at most ROOM_WAITS times, then goes anyway (never a wedge).
   */
  room?: (chatId: string) => boolean
  /**
   * The Mac can reach the network (a DNS lookup of the API host). Offline: a resume after a network
   * failure is not sent, it looks again in a minute. Unknown (no probe): it goes by the backoff alone.
   */
  online?: () => Promise<boolean>
}

/** How long a resume waits for the network to come back before it looks again. */
export const OFFLINE_RETRY_MS = 60_000

export const ROOM_RETRY_MS = 60_000
export const ROOM_WAITS = 10

interface Turn {
  endedAt: number
  ok: boolean
  reply: string
  tools: number
  stoppedByPerson: boolean
  endedOnLimit: boolean
  endedOnNetwork: boolean
}

export interface StallWatcher {
  onEvent: (
    chatId: string,
    data: { kind: string; text?: string; ok?: boolean; source?: string }
  ) => void
  /** Look at one agent now (what the timer runs). */
  check: (chatId: string) => Promise<StallDecision | null>
  /** A resume is about to go or just went: the card says Waiting, not Done. */
  pending: (chatId: string) => boolean
  /**
   * Superagent sent it on itself after a restart (main/restart-resume.ts): the same run, so the
   * per-request cap counts it (`total`: its resumes so far, across restarts) and the next turn is
   * judged for getting anywhere.
   */
  noteResume: (chatId: string, total: number) => void
  /** The Mac woke or the network came back: look again now at every agent that stopped on the network. */
  recheckNetwork: () => void
  stop: () => void
}

export function createStallWatcher(deps: StallDeps): StallWatcher {
  const runs = new Map<string, StallRun>()
  const last = new Map<string, Turn>()
  const current = new Map<string, { reply: string; tools: number }>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  /** Our own resume on its way in, with when: its echo is not the person writing. */
  const sending = new Map<string, number>()
  /** How many times a resume waited for room. */
  const roomWaits = new Map<string, number>()

  const runOf = (id: string): StallRun => {
    let r = runs.get(id)
    if (!r) runs.set(id, (r = freshStallRun()))
    return r
  }

  function schedule(chatId: string, at: number): void {
    clearTimeout(timers.get(chatId))
    const t = setTimeout(
      () => {
        timers.delete(chatId)
        void check(chatId).catch(() => undefined)
      },
      Math.max(0, at - deps.now())
    )
    ;(t as { unref?: () => void }).unref?.()
    timers.set(chatId, t)
  }

  async function check(chatId: string): Promise<StallDecision | null> {
    const turn = last.get(chatId)
    if (!turn) return null
    const live = deps.facts(chatId)
    if (!live) return null
    const run = runOf(chatId)
    const d = stallDecision(
      {
        ...live,
        now: deps.now(),
        endedAt: turn.endedAt,
        ok: turn.ok,
        reply: turn.reply,
        tools: turn.tools,
        stoppedByPerson: turn.stoppedByPerson,
        endedOnLimit: turn.endedOnLimit,
        endedOnNetwork: turn.endedOnNetwork
      },
      run
    )
    if (
      d.act === 'resume' &&
      turn.endedOnNetwork &&
      deps.online &&
      !(await deps.online().catch(() => true))
    ) {
      schedule(chatId, deps.now() + OFFLINE_RETRY_MS)
      deps.log?.(chatId, 'resume waits: the Mac is offline')
      return { act: 'wait', at: deps.now() + OFFLINE_RETRY_MS }
    }
    if (d.act === 'resume' && deps.room && !deps.room(chatId)) {
      const n = (roomWaits.get(chatId) ?? 0) + 1
      if (n <= ROOM_WAITS) {
        roomWaits.set(chatId, n)
        if (n === 1) deps.log?.(chatId, 'resume waits: the most agents are working')
        schedule(chatId, deps.now() + ROOM_RETRY_MS)
        return null
      }
    }
    roomWaits.delete(chatId)
    if (d.act === 'wait') schedule(chatId, d.at)
    else if (d.act === 'resume') {
      sending.set(chatId, deps.now())
      noteResumed(run)
      const r = await deps.send(chatId, d.text).catch(() => ({ ok: false }))
      if (!r.ok) {
        sending.delete(chatId)
        run.resumes = Math.max(0, run.resumes - 1)
        run.awaiting = false
        deps.log?.(chatId, `resume not delivered (${d.why})`)
        return d
      }
      // Done with this turn; the next one is judged afresh.
      last.delete(chatId)
      deps.resumed?.(chatId, d.why)
      deps.log?.(chatId, `resumed: ${d.why}`)
    } else if (d.act === 'stop') {
      run.gaveUp = true
      last.delete(chatId)
      deps.gaveUp?.(chatId, `Stopped: ${d.note}`)
      deps.log?.(chatId, `gave up: ${d.note}`)
    }
    return d
  }

  function onEvent(
    chatId: string,
    data: { kind: string; text?: string; ok?: boolean; source?: string }
  ): void {
    if (data.kind === 'user') {
      const at = sending.get(chatId)
      sending.delete(chatId)
      // Our own resume, or another Superagent notice (a keep-going nudge, a slot resume): not the
      // person, so the run and its limits go on.
      if ((at !== undefined && deps.now() - at < 30_000) || data.source === 'superagent') {
        clearTimeout(timers.get(chatId))
        timers.delete(chatId)
        last.delete(chatId)
        return
      }
      // The person (or Main) wrote: a new run with fresh limits, and the old turn is over.
      runs.delete(chatId)
      last.delete(chatId)
      clearTimeout(timers.get(chatId))
      timers.delete(chatId)
      return
    }
    if (data.kind === 'tool') {
      const c = current.get(chatId) ?? { reply: '', tools: 0 }
      c.tools += 1
      current.set(chatId, c)
      return
    }
    if (data.kind === 'assistant' && data.text) {
      const c = current.get(chatId) ?? { reply: '', tools: 0 }
      c.reply = data.text
      current.set(chatId, c)
      return
    }
    if (data.kind === 'turn_end') {
      const c = current.get(chatId) ?? { reply: '', tools: 0 }
      current.delete(chatId)
      if (!deps.facts(chatId)) return
      afterTurn(runOf(chatId), c)
      const endedOnLimit = !!c.reply && deps.isLimitText(c.reply)
      const turn: Turn = {
        endedAt: deps.now(),
        ok: data.ok !== false,
        reply: c.reply,
        tools: c.tools,
        stoppedByPerson: deps.stopped(chatId),
        endedOnLimit,
        endedOnNetwork: !endedOnLimit && isNetworkFailure(c.reply)
      }
      last.set(chatId, turn)
      // First look: a moment after the limit switch's window, else after the stall delay. The
      // decision itself says how long to wait, so start with a near look.
      schedule(chatId, turn.endedAt + 1_000)
    }
  }

  return {
    onEvent,
    check,
    pending(chatId) {
      const at = sending.get(chatId)
      return at !== undefined && deps.now() - at < 30_000
    },
    noteResume(chatId, total) {
      const run = runOf(chatId)
      noteResumed(run)
      run.resumes = Math.max(run.resumes, total)
      sending.set(chatId, deps.now())
    },
    recheckNetwork() {
      for (const [chatId, turn] of last) {
        if (!turn.endedOnNetwork) continue
        // The backoff was for a network that was down; it is worth one look now.
        const run = runs.get(chatId)
        if (run) run.netTries = 0
        schedule(chatId, deps.now() + 5_000)
      }
    },
    stop() {
      for (const t of timers.values()) clearTimeout(t)
      timers.clear()
    }
  }
}
