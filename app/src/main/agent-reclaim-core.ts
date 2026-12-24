import {
  Ledger,
  classify,
  freedLine,
  noFreed,
  procKey,
  reclaimTargets,
  recordUnder,
  dueReason,
  descendants,
  type Freed,
  type LeftoverKind,
  type Proc,
  isServiceEmulator,
  isTestApp,
  type ReclaimReason
} from '../shared/agent-leftovers'

/**
 * Superagent frees what an agent leaves behind, so the agents do not have to (shared/agent-leftovers.ts
 * has the rules; agent-reclaim.ts wires this to the app). No Electron here: the process table, the
 * killing and the simulators come in as dependencies, so a test (or a real run in a script) drives it.
 *
 * While an agent runs, a light sample (one `ps`, at most every SAMPLE_MS and only while an agent
 * runs) records what is under its backend process. When the agent finishes, goes idle, is closed or
 * its turn is killed, ITS recorded processes (and what they started) are stopped, ITS simulators are
 * shut down. Nothing else is touched.
 */

export const SAMPLE_MS = 60_000
export const TERM_GRACE_MS = 2_500

export interface ReclaimDeps {
  ps: () => Promise<Proc[]>
  kill: (pid: number, signal: 'SIGTERM' | 'SIGKILL') => void
  sleep?: (ms: number) => Promise<void>
  selfPid: number
  /** The backend process ids of the chat's live agents. */
  rootsOf: (chatId: string) => number[]
  /** Chats with a live agent. */
  runningChats: () => string[]
  /** Whether a simulator is booked to this chat (cheap, in memory). */
  ownsSims: (chatId: string) => boolean
  /** Shut down this chat's own booted simulators; returns how many. */
  shutSims: (chatId: string) => Promise<number>
  closed: (chatId: string) => boolean
  done: (chatId: string) => boolean
  generating: (chatId: string) => boolean
  /** Background tasks, an open approval or a queued build slot. */
  waitingOn: (chatId: string) => number
  now?: () => number
  log?: (line: string) => void
  /** Something of this agent's was stopped (for the quiet chat note). */
  onStopped?: (chatId: string, procs: Proc[], sims: number, reason: ReclaimReason | 'turn-end' | 'idle-sweep' | 'asked') => void
}

export interface Held {
  chatId: string
  procs: number
  kinds: LeftoverKind[]
}

export function createReclaimer(deps: ReclaimDeps) {
  const now = deps.now ?? Date.now
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const ledger = new Ledger()
  const baseline = new Map<string, Set<string>>()
  const turnEnded = new Map<string, number>()
  const freed = new Map<string, Freed>()
  /** Chats already freed for their present state; cleared when the agent works again. */
  const reclaimed = new Set<string>()
  let last: Proc[] = []
  let total: Freed = noFreed()

  const alive = (key: string, live: Proc[]): boolean => live.some((p) => procKey(p) === key)

  async function sample(): Promise<Proc[]> {
    const live = await deps.ps().catch(() => last)
    last = live
    for (const chatId of deps.runningChats()) {
      const roots = deps.rootsOf(chatId)
      if (!roots.length) continue
      // First look at this agent: what is under it now is its own plumbing, not its work.
      if (!baseline.has(chatId)) {
        baseline.set(chatId, new Set(roots.flatMap((r) => descendants(live, r)).map(procKey)))
        continue
      }
      for (const r of roots) recordUnder(ledger, chatId, r, live, baseline.get(chatId)!)
    }
    for (const chatId of ledger.chats()) ledger.prune(chatId, live)
    return live
  }

  /** Stop this agent's leftovers and shut its simulators. Returns what was freed. */
  async function reclaim(
    chatId: string,
    reason: ReclaimReason | 'turn-end',
    only?: (p: { args: string }) => boolean
  ): Promise<Freed> {
    let live = await sample()
    // A Firestore-style emulator follows one rule while its agent is open: 30 quiet minutes with nobody connected
    // (idle-sweep.ts). Only closing the agent takes it at once.
    const spare = reason === 'closed' ? undefined : (p: { args: string }): boolean => isServiceEmulator(p.args)
    // The agent's own backend is not ours to stop here (a Done agent can still be talked to): only
    // what it left. Stop what it still waits on? No: callers never ask while it waits (dueReason).
    const first = reclaimTargets({ chatId, ledger, live, selfPid: deps.selfPid, only, spare })
    for (const p of first) deps.kill(p.pid, 'SIGTERM')
    if (first.length) {
      await sleep(TERM_GRACE_MS)
      live = await deps.ps().catch(() => live)
      for (const p of first) if (alive(procKey(p), live)) deps.kill(p.pid, 'SIGKILL')
      if (first.some((p) => alive(procKey(p), live))) {
        await sleep(300)
        live = await deps.ps().catch(() => live)
      }
    }
    const gone = first.filter((p) => !alive(procKey(p), live))
    last = live
    ledger.prune(chatId, live)
    let sims = 0
    if (!only && deps.ownsSims(chatId)) sims = await deps.shutSims(chatId).catch(() => 0)
    const f: Freed = { sims, procs: gone.length }
    if (f.sims || f.procs) {
      deps.onStopped?.(chatId, gone, sims, reason)
      const acc = freed.get(chatId) ?? noFreed()
      freed.set(chatId, { sims: acc.sims + f.sims, procs: acc.procs + f.procs })
      total = { sims: total.sims + f.sims, procs: total.procs + f.procs }
      deps.log?.(
        `reclaim ${chatId.slice(0, 8)} (${reason}): ${freedLine(f)}${gone.length ? ` [${gone.map((p) => `${p.pid} ${p.args.slice(0, 60)}`).join(' | ')}]` : ''}`
      )
    }
    if (!only) reclaimed.add(chatId)
    return f
  }

  /**
   * Its turn ended a moment ago and it waits on nothing live: stop the test apps it started (Electron,
   * Playwright's browsers, dev servers, watchers) now, not after the idle rule's 5 minutes. Never while
   * a turn runs or it waits on a background task, an approval or a build slot. Simulators stay with
   * their own rule (sim-handoff).
   */
  async function reclaimTestApps(chatId: string): Promise<Freed> {
    if (deps.generating(chatId) || deps.waitingOn(chatId) > 0) return noFreed()
    if (!ledger.of(chatId).some((e) => isTestApp(e.args))) return noFreed()
    return reclaim(chatId, 'turn-end', (p) => isTestApp(p.args))
  }

  /** One look at every chat that may hold something: free those that are due. */
  async function tick(): Promise<{ chatId: string; reason: ReclaimReason; freed: Freed }[]> {
    const live = await sample()
    void live
    const running = new Set(deps.runningChats())
    const chats = new Set([...ledger.chats(), ...turnEnded.keys()])
    const out: { chatId: string; reason: ReclaimReason; freed: Freed }[] = []
    for (const chatId of chats) {
      if (deps.generating(chatId)) reclaimed.delete(chatId)
      const holds = ledger.of(chatId).length > 0 || deps.ownsSims(chatId)
      if (!holds || reclaimed.has(chatId)) continue
      const reason = dueReason({
        closed: deps.closed(chatId),
        generating: deps.generating(chatId),
        exited: !running.has(chatId),
        done: deps.done(chatId),
        waitingOn: deps.waitingOn(chatId),
        idleSince: turnEnded.get(chatId) ?? null,
        now: now()
      })
      if (!reason) continue
      out.push({ chatId, reason, freed: await reclaim(chatId, reason) })
    }
    return out
  }

  /**
   * Stop these processes of this agent (the Conductor asked, or the idle sweep): each must be in its
   * ledger, alive with the same start time, and none of the never-kill ones (Superagent, its ancestors,
   * plumbing, another agent's). Their children go too. Returns the processes that are gone.
   */
  async function stopPids(
    chatId: string,
    pids: number[],
    why: 'idle-sweep' | 'asked'
  ): Promise<Proc[]> {
    let live = await deps.ps().catch(() => last)
    const allowed = reclaimTargets({ chatId, ledger, live, selfPid: deps.selfPid })
    const want = new Set(pids)
    const roots = allowed.filter((p) => want.has(p.pid))
    const rootSet = new Set(roots.map((p) => p.pid))
    // a chosen process and whatever it started (only what the ledger allows)
    const pick = allowed.filter((p) => {
      if (rootSet.has(p.pid)) return true
      const byPid = new Map(live.map((x) => [x.pid, x]))
      for (let q = byPid.get(p.ppid), i = 0; q && i < 64; q = byPid.get(q.ppid), i++) if (rootSet.has(q.pid)) return true
      return false
    })
    for (const p of pick) deps.kill(p.pid, 'SIGTERM')
    if (!pick.length) return []
    await sleep(TERM_GRACE_MS)
    live = await deps.ps().catch(() => live)
    for (const p of pick) if (alive(procKey(p), live)) deps.kill(p.pid, 'SIGKILL')
    await sleep(300)
    live = await deps.ps().catch(() => live)
    last = live
    ledger.prune(chatId, live)
    const gone = pick.filter((p) => !alive(procKey(p), live))
    if (gone.length) {
      const acc = freed.get(chatId) ?? noFreed()
      freed.set(chatId, { sims: acc.sims, procs: acc.procs + gone.length })
      total = { sims: total.sims, procs: total.procs + gone.length }
      deps.onStopped?.(chatId, gone, 0, why)
      deps.log?.(`stop ${chatId.slice(0, 8)} (${why}): ${gone.map((p) => `${p.pid} ${p.args.slice(0, 60)}`).join(' | ')}`)
    }
    return gone
  }

  return {
    stopPids,
    reclaimTestApps,
    sample,
    reclaim,
    tick,
    /** A new turn: what it starts is recorded again, and an earlier clean-up is forgotten. */
    noteStarted(chatId: string): void {
      turnEnded.delete(chatId)
      reclaimed.delete(chatId)
    },
    noteTurnEnd(chatId: string): void {
      turnEnded.set(chatId, now())
      reclaimed.delete(chatId)
    },
    /** The conversation is gone for good: its ledger and counts too. */
    forget(chatId: string): void {
      ledger.forget(chatId)
      baseline.delete(chatId)
      turnEnded.delete(chatId)
      reclaimed.delete(chatId)
    },
    freedOf: (chatId: string): Freed | null => freed.get(chatId) ?? null,
    totals: (): Freed => ({ ...total }),
    /** What a chat still holds (alive in the last sample), for finished agents' leak lines. */
    held(): Held[] {
      const out: Held[] = []
      for (const chatId of ledger.chats()) {
        const mine = ledger.of(chatId).filter((e) => alive(procKey(e), last))
        if (mine.length) out.push({ chatId, procs: mine.length, kinds: mine.map((e) => classify(e.args)) })
      }
      return out
    },
    _ledger: ledger
  }
}

export type Reclaimer = ReturnType<typeof createReclaimer>
