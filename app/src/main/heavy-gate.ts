import type { HeavyKind } from '../shared/heavy-jobs'

/**
 * The heavy-job gate: a few shared slots that agents' heavy shell commands (builds, test suites, e2e,
 * installs, xcodebuild) take before they run. The rest wait in order, in the PreToolUse hook (which
 * Claude Code gives up to 600 s), and the card says "Waiting for a build slot". A slot is given back
 * when the command's result arrives in the agent's stream, when its turn ends, when the agent exits,
 * or after MAX_HOLD_MS whatever happens. A command sent to the background holds its slot until the
 * turn ends (its result comes back at once, while the work goes on).
 *
 * Fail-open, like every other hook verdict: a job that waited MAX_WAIT_MS runs anyway, so the gate can
 * slow an agent down but never wedge it. Nothing is kept on disk: after a restart every slot is free
 * (the agents that held them were children of the app and are gone).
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
  since: number
}

export interface GateDeps {
  /** How many may run now (the setting, fewer while the Mac is loaded). */
  slots: () => number
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (t: unknown) => void
  onChange?: (chatIds: string[]) => void
}

export const MAX_WAIT_MS = 9 * 60_000
export const MAX_HOLD_MS = 20 * 60_000
const RECHECK_MS = 5_000

export function createHeavyGate(deps: GateDeps): {
  acquire: (job: Omit<HeavyJob, 'since'>) => Promise<'granted' | 'timeout'>
  releaseTool: (toolUseId: string) => void
  /** The hook's request went away (the agent was killed while it waited or ran): drop it, whatever it was. */
  cancel: (toolUseId: string) => void
  /**
   * The person is being asked whether this chat's command may run (a permission prompt comes after
   * the PreToolUse hook, so the slot was already taken): give the slot back while they decide.
   * Returns the jobs taken out, to acquire again if the answer is yes.
   */
  pauseChat: (chatId: string) => HeavyJob[]
  /** The limit may have changed (a setting): let through whoever now fits. */
  recheck: () => void
  /** The person said "run it now": this chat's waiting job runs at once, over the limit. */
  skip: (chatId: string) => boolean
  releaseChat: (chatId: string) => void
  turnEnded: (chatId: string) => void
  running: () => HeavyJob[]
  waiting: () => HeavyJob[]
  stateOf: (
    chatId: string
  ) => { slot: 'running' | 'waiting'; kind: HeavyKind; ahead: number } | null
} {
  const now = deps.now ?? Date.now
  const setT = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
  const clearT = deps.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>))
  const run: HeavyJob[] = []
  const queue: { job: HeavyJob; grant: (v: 'granted' | 'timeout') => void }[] = []
  let ticker: unknown = null

  const changed = (ids: string[]): void => {
    if (ids.length) deps.onChange?.([...new Set(ids)])
  }

  const pump = (): void => {
    const t = now()
    const touched: string[] = []
    // A slot nobody gave back (a lost result) is taken back after MAX_HOLD_MS.
    for (let i = run.length - 1; i >= 0; i--) {
      if (t - run[i].since > MAX_HOLD_MS) touched.push(...run.splice(i, 1).map((j) => j.chatId))
    }
    let free = Math.max(0, deps.slots() - run.length)
    while (queue.length && free > 0) {
      const next = queue.shift()!
      next.job.since = t
      run.push(next.job)
      touched.push(next.job.chatId)
      next.grant('granted')
      free--
    }
    // Waited too long: run anyway (fail-open).
    for (let i = queue.length - 1; i >= 0; i--) {
      if (t - queue[i].job.since > MAX_WAIT_MS) {
        const [late] = queue.splice(i, 1)
        late.job.since = t
        run.push(late.job)
        touched.push(late.job.chatId)
        late.grant('timeout')
      }
    }
    // Only while someone waits: the load may fall, or a job time out.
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
        gone.push(q.job.chatId)
        q.grant('granted') // nothing will run it now; let the hook answer
      }
    }
    if (gone.length) {
      changed(gone)
      pump()
    }
  }

  return {
    acquire(j) {
      const job: HeavyJob = { ...j, since: now() }
      if (run.length < deps.slots() && !queue.length) {
        run.push(job)
        changed([job.chatId])
        return Promise.resolve('granted')
      }
      return new Promise((grant) => {
        queue.push({ job, grant })
        changed([job.chatId])
        pump()
      })
    },
    releaseTool(toolUseId) {
      // A background command's result arrives at once; it keeps its slot until the turn ends.
      drop((j) => j.toolUseId === toolUseId && !j.background)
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
      q.job.since = now()
      run.push(q.job)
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
    stateOf(chatId) {
      const r = run.find((j) => j.chatId === chatId)
      if (r) return { slot: 'running', kind: r.kind, ahead: 0 }
      const i = queue.findIndex((q) => q.job.chatId === chatId)
      if (i < 0) return null
      return { slot: 'waiting', kind: queue[i].job.kind, ahead: i }
    }
  }
}
