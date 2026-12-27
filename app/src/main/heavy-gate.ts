import type { HeavyKind } from '../shared/heavy-jobs'
import { LOAD_POLICY, capKeys, isUngated, kindCap, maxWaitFor } from '../shared/load-policy'

/**
 * The heavy-job gate: agents' heavy shell commands (builds, test suites, e2e, installs, xcodebuild)
 * pass through it in the PreToolUse hook before they run. The rules (numbers in shared/load-policy.ts):
 *  - slots: how many gated jobs may run at once. No limit unless the Mac is busy (governor.ts).
 *  - caps: one Xcode build and one e2e run that opens a window at a time, whatever the slots. A job
 *    held only by its cap never holds up the jobs behind it.
 *  - ungated kinds (a typecheck) never wait and take no slot; they are listed as running.
 *  - an idle Mac (deps.idle) lets a job in past any limit, one per burstGapMs (the load lags).
 * The rest wait in order, and the card says "Waiting for a build slot" once a job has waited
 * showWaitMs (a short queue does not flash). A slot is given back when the command's result arrives
 * in the agent's stream, when its turn ends, when the agent exits, or after MAX_HOLD_MS whatever
 * happens. A command sent to the background holds its slot until it ends (taskEnded) or the turn does:
 * until 2026-12-25 only the turn's end counted, and a build of minutes kept the one Xcode slot for a
 * median of 15 (.superagent/win-hunt/WINS.md).
 *
 * Fail-open, like every other hook verdict: a job that waited MAX_WAIT_MS runs anyway (`late`, and
 * its card says so), so the gate can slow an agent down but never wedge it. Nothing is kept on disk:
 * after a restart every slot is free (the agents that held them were children of the app and are gone).
 *
 * Nobody waits for ever:
 *  - a crash or kill: the agent's exit gives back its slot and its place in the queue (releaseChat);
 *    the hook request dying while it waits does the same (cancel, from hooks.ts);
 *  - a result that never arrives: the slot is a lease, taken back after MAX_HOLD_MS;
 *  - a long queue: first come, first served, and after MAX_WAIT_MS a job runs anyway;
 *  - the person: "Run now" on the card (skip) lets a waiting job through at once.
 */

export interface HeavyJob {
  chatId: string
  toolUseId: string
  kind: HeavyKind
  background: boolean
  /** An e2e run that opens windows (shared/heavy-jobs.ts opensWindow): one at a time. */
  windowed?: boolean
  /** When it started running, or (while it waits) when it asked. */
  since: number
  /** It waited MAX_WAIT_MS and was let through anyway. */
  late?: boolean
  /** How long it waited before it ran (0: at once). */
  waitedMs?: number
}

export interface GateDeps {
  /** How many gated jobs may run now (Infinity unless the Mac is busy). */
  slots: () => number
  /** The Mac is idle (load under LOAD_POLICY.idleRatio × cores): nothing waits. */
  idle?: () => boolean
  /** The Mac is busy (the load latch): a job waits up to maxWaitBusyMs instead of maxWaitMs. */
  busy?: () => boolean
  /** The Mac is overloaded (LOAD_POLICY.overloadRatio × cores): nothing runs "anyway" for maxWaitOverloadMs. */
  overloaded?: () => boolean
  /**
   * Neither idle nor busy: gated jobs start at most one per LOAD_POLICY.warmGapMs, so a burst
   * does not outrun the 1-minute load average.
   */
  warm?: () => boolean
  /**
   * Heavy work running under agents WITHOUT a slot (seen in `ps`: a script's xcodebuild, a render, an
   * unrecognised runner). Counted against the slots and the caps like a running job.
   */
  untracked?: () => { chatId: string; kind: HeavyKind }[]
  /** One line per decision worth keeping (agents.log). */
  log?: (chatId: string, what: string) => void
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (t: unknown) => void
  onChange?: (chatIds: string[]) => void
}

export const MAX_WAIT_MS = LOAD_POLICY.maxWaitMs
export const MAX_HOLD_MS = 20 * 60_000
export const SHOW_WAIT_MS = LOAD_POLICY.showWaitMs
const RECHECK_MS = 5_000

type JobIn = Omit<HeavyJob, 'since' | 'late' | 'waitedMs'>

export function createHeavyGate(deps: GateDeps): {
  acquire: (job: JobIn) => Promise<'granted' | 'timeout'>
  releaseTool: (toolUseId: string) => void
  /** The CLI says the background work this call started is over: its slot goes back now. */
  taskEnded: (toolUseId: string) => void
  /** The hook's request went away (the agent was killed while it waited or ran): drop it, whatever it was. */
  cancel: (toolUseId: string) => void
  /**
   * The person is being asked whether this chat's command may run (a permission prompt comes after
   * the PreToolUse hook, so the slot was already taken): give the slot back while they decide.
   * Returns the jobs taken out, to acquire again if the answer is yes.
   */
  pauseChat: (chatId: string) => HeavyJob[]
  /** The limit may have changed (a setting, the load): let through whoever now fits. */
  recheck: () => void
  /** The person said "run it now": this chat's waiting job runs at once, over the limit. */
  skip: (chatId: string) => boolean
  releaseChat: (chatId: string) => void
  turnEnded: (chatId: string) => void
  running: () => HeavyJob[]
  /** Every job in the queue, however short its wait so far. */
  waiting: () => HeavyJob[]
  /** The jobs that have waited long enough to be shown (SHOW_WAIT_MS): cards and counts use these. */
  shownWaiting: () => HeavyJob[]
  stateOf: (
    chatId: string
  ) => { slot: 'running' | 'waiting'; kind: HeavyKind; ahead: number; late?: boolean } | null
} {
  const now = deps.now ?? Date.now
  const setT = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
  const clearT = deps.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>))
  const run: HeavyJob[] = []
  const queue: { job: HeavyJob; grant: (v: 'granted' | 'timeout') => void }[] = []
  /** Waiting jobs already shown (crossed SHOW_WAIT_MS), so the cards are told once. */
  const shown = new Set<string>()
  let ticker: unknown = null
  /** When a job last went in past a limit on an idle Mac. */
  let lastBurst = -Infinity

  const changed = (ids: string[]): void => {
    if (ids.length) deps.onChange?.([...new Set(ids)])
  }

  const isIdle = (): boolean => {
    try {
      return deps.idle?.() ?? false
    } catch {
      return false
    }
  }
  const safe = <T,>(f: (() => T) | undefined, d: T): T => {
    try {
      return f ? f() : d
    } catch {
      return d
    }
  }
  /** Heavy work seen under agents that hold no slot for it (a chat's own gated job of that kind covers it). */
  const untracked = (): { chatId: string; kind: HeavyKind }[] =>
    safe(deps.untracked, []).filter(
      (u) => !isUngated(u.kind) && !run.some((j) => j.chatId === u.chatId && j.kind === u.kind)
    )
  /** Gated jobs running (what the slots count), and how many under a cap run. */
  const used = (): number => run.filter((j) => !isUngated(j.kind)).length + untracked().length
  const capUsed = (key: string): number =>
    run.filter((j) => capKeys(j).includes(key)).length +
    untracked().filter((u) => capKeys(u).includes(key)).length
  /** When a gated job last started (for the warm-zone pacing). */
  let lastStart = -Infinity

  /** May it run now, and does it need the idle allowance to? */
  const admit = (job: HeavyJob, t: number): 'yes' | 'burst' | 'no' => {
    if (isUngated(job.kind)) return 'yes'
    const withinCap = capKeys(job).every((key) => capUsed(key) < kindCap(key))
    const withinSlots = used() < deps.slots()
    const paced = !safe(deps.warm, false) || t - lastStart >= LOAD_POLICY.warmGapMs
    if (withinCap && withinSlots && paced) return 'yes'
    return isIdle() && t - lastBurst >= LOAD_POLICY.burstGapMs ? 'burst' : 'no'
  }

  const start = (job: HeavyJob, t: number, late = false): void => {
    job.waitedMs = Math.max(0, t - job.since)
    job.since = t
    if (late) job.late = true
    shown.delete(job.toolUseId)
    if (!isUngated(job.kind)) lastStart = t
    run.push(job)
    if (job.waitedMs >= SHOW_WAIT_MS || late)
      deps.log?.(job.chatId, `${job.kind} ${late ? 'ran anyway' : 'got a slot'} after ${Math.round(job.waitedMs / 1000)} s`)
  }

  const pump = (): void => {
    const t = now()
    const touched: string[] = []
    // A slot nobody gave back (a lost result) is taken back after MAX_HOLD_MS.
    for (let i = run.length - 1; i >= 0; i--) {
      if (t - run[i].since > MAX_HOLD_MS) touched.push(...run.splice(i, 1).map((j) => j.chatId))
    }
    // First come, first served, but one held back by its cap lets the next through.
    for (let i = 0; i < queue.length; ) {
      const next = queue[i]
      const a = admit(next.job, t)
      if (a === 'no') {
        i++
        continue
      }
      if (a === 'burst') lastBurst = t
      queue.splice(i, 1)
      start(next.job, t)
      touched.push(next.job.chatId)
      next.grant('granted')
    }
    // Waited too long: run anyway (fail-open), and the card says so. Longer while the Mac is busy.
    // A one-at-a-time kind (an Xcode build, an e2e run) waits the long wait whenever the Mac is not
    // idle: on 2026-12-01 (beta.88) five iOS agents each ran "anyway" after 2 min and two builds overlapped.
    const busyNow = safe(deps.busy, false)
    const idleNow = isIdle()
    for (let i = queue.length - 1; i >= 0; i--) {
      const capped = capKeys(queue[i].job).length > 0
      const maxWait = maxWaitFor(busyNow || (capped && !idleNow), safe(deps.overloaded, false))
      if (t - queue[i].job.since >= maxWait) {
        const [late] = queue.splice(i, 1)
        start(late.job, t, true)
        touched.push(late.job.chatId)
        late.grant('timeout')
      }
    }
    // A wait that just crossed SHOW_WAIT_MS: now the card says so.
    for (const q of queue) {
      if (!shown.has(q.job.toolUseId) && t - q.job.since >= SHOW_WAIT_MS) {
        shown.add(q.job.toolUseId)
        touched.push(q.job.chatId)
      }
    }
    // Only while someone waits: the load may fall, a wait cross a line, or a job time out.
    if (queue.length && !ticker) {
      ticker = setT(() => {
        ticker = null
        pump()
      }, RECHECK_MS)
    } else if (!queue.length && ticker) {
      clearT(ticker)
      ticker = null
    }
    changed(touched)
  }

  const drop = (pred: (j: HeavyJob) => boolean): void => {
    const gone: string[] = []
    for (let i = run.length - 1; i >= 0; i--)
      if (pred(run[i])) gone.push(...run.splice(i, 1).map((j) => j.chatId))
    for (let i = queue.length - 1; i >= 0; i--) {
      if (pred(queue[i].job)) {
        const [q] = queue.splice(i, 1)
        shown.delete(q.job.toolUseId)
        gone.push(q.job.chatId)
        q.grant('granted') // nothing will run it now; let the hook answer
      }
    }
    if (gone.length) {
      changed(gone)
      pump()
    }
  }

  const shownWaiting = (): HeavyJob[] =>
    queue.filter((q) => now() - q.job.since >= SHOW_WAIT_MS).map((q) => ({ ...q.job }))

  return {
    acquire(j) {
      const t = now()
      const job: HeavyJob = { ...j, since: t }
      // Nobody that could run waits ahead of it (one held by its cap does not count).
      const ahead = queue.some((q) => admit(q.job, t) !== 'no')
      const a = admit(job, t)
      if (a !== 'no' && (isUngated(job.kind) || !ahead)) {
        if (a === 'burst') lastBurst = t
        start(job, t)
        changed([job.chatId])
        return Promise.resolve('granted')
      }
      return new Promise((grant) => {
        queue.push({ job, grant })
        // Not shown yet: a card says it waits only after SHOW_WAIT_MS.
        pump()
      })
    },
    releaseTool(toolUseId) {
      // A background command's result arrives at once; it keeps its slot until the turn ends.
      drop((j) => j.toolUseId === toolUseId && !j.background)
    },
    taskEnded(toolUseId) {
      drop((j) => j.toolUseId === toolUseId && run.includes(j))
    },
    cancel(toolUseId) {
      drop((j) => j.toolUseId === toolUseId)
    },
    recheck: () => pump(),
    pauseChat(chatId) {
      const out = run.filter((j) => j.chatId === chatId && !j.background)
      if (out.length) drop((j) => out.includes(j))
      return out.map((j) => ({ ...j }))
    },
    skip(chatId) {
      const i = queue.findIndex((q) => q.job.chatId === chatId)
      if (i < 0) return false
      const [q] = queue.splice(i, 1)
      start(q.job, now())
      q.grant('granted')
      changed([chatId])
      pump()
      return true
    },
    releaseChat(chatId) {
      drop((j) => j.chatId === chatId)
    },
    turnEnded(chatId) {
      drop((j) => j.chatId === chatId && run.includes(j))
    },
    running: () => run.map((j) => ({ ...j })),
    waiting: () => queue.map((q) => ({ ...q.job })),
    shownWaiting,
    stateOf(chatId) {
      const r = run.find((j) => j.chatId === chatId)
      if (r) return { slot: 'running', kind: r.kind, ahead: 0, ...(r.late ? { late: true } : {}) }
      const shownQ = queue.filter((q) => now() - q.job.since >= SHOW_WAIT_MS)
      const i = shownQ.findIndex((q) => q.job.chatId === chatId)
      if (i < 0) return null
      return { slot: 'waiting', kind: shownQ[i].job.kind, ahead: i }
    }
  }
}
