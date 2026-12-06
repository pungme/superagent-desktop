import type Database from 'better-sqlite3'
import {
  checkWatches,
  describeCond,
  promiseSuperseded,
  staleWatch,
  supersededBy,
  type PromiseRef,
  expiredMessage,
  heartbeatDecision,
  resumeMessage,
  SLOT_LOAD_BELOW,
  stepSlotQueue,
  waitsOnLoad,
  watchKey,
  watchMessage,
  type AgentFacts,
  type SlotQueue,
  type Watch,
  type WatchCond,
  type WatchFacts
} from '../shared/conductor-watch'

/**
 * Wakes the Conductor without the person asking (shared/conductor-watch.ts has the rules).
 * A cheap timer in the main process, no LLM: every tick it checks the Conductor's watches, the
 * heartbeat and the build-slot queue, and sends a [Superagent] notice when something came true.
 *
 * No Electron and no store import: everything comes in through `WatchDeps`, so a unit test runs
 * it with an in-memory database, a fake load and a fake clock.
 */

type Db = Database.Database

export interface WatchAgent extends AgentFacts {
  chatId: string
  title: string
  ticket: number | null
  stateWhy?: string
}

export interface WatchDeps {
  db: () => Db
  now: () => number
  /** The 1-minute load average. */
  load: () => number
  /**
   * A waiting agent may be sent on now (the Mac is not busy, shared/load-policy.ts). Default: the
   * load is under SLOT_LOAD_BELOW.
   */
  slotOpen?: (load1: number) => boolean
  /** How many waiting agents may be sent on at once (the gate's slots). Default 1. */
  slotMax?: () => number
  /** Every project with a Conductor: its id and its Main chat. */
  conductors: () => { workspaceId: string; chatId: string }[]
  /** Its open agents as the watches need them; `withGit` when an "on main" watch needs commits. */
  agents: (workspaceId: string, withGit: boolean) => WatchAgent[]
  isGenerating: (chatId: string) => boolean
  /** The person is typing to this chat (a draft written in the last two minutes). */
  typing: (chatId: string) => boolean
  /** The open promises' `what`. */
  promises: (workspaceId: string) => string[]
  send: (chatId: string, text: string) => Promise<{ ok: boolean }>
  /** The Conductor view should re-read (a watch was added, fired or cancelled). */
  changed: (workspaceId: string) => void
  /** The open promises in full (to close superseded ones and link watches to them). */
  openPromises?: (workspaceId: string) => { key: string; what: string; waitingOn: string; doneWhen: string }[]
  /** Close a promise silently (superseded); the store records it as closed. */
  closePromise?: (workspaceId: string, key: string, why: string) => void
  /**
   * Superagent tidies by itself (rules v10): closes the finished reviewers and agents whose change
   * landed or was replaced. Returns one line on what it did, or null.
   */
  tidy?: (workspaceId: string) => string | null | Promise<string | null>
  /** Log what was closed and why (agent-log). */
  log?: (workspaceId: string, what: string) => void
}

function ensure(db: Db): void {
  db.exec(`CREATE TABLE IF NOT EXISTS conductor_watches (
    workspaceId TEXT NOT NULL,
    id TEXT NOT NULL,
    data TEXT NOT NULL,
    PRIMARY KEY (workspaceId, id)
  )`)
}

export function listWatches(db: Db, workspaceId: string): Watch[] {
  ensure(db)
  const rows = db
    .prepare('SELECT data FROM conductor_watches WHERE workspaceId = ?')
    .all(workspaceId) as { data: string }[]
  const out: Watch[] = []
  for (const r of rows) {
    try {
      out.push(JSON.parse(r.data) as Watch)
    } catch {
      // a broken row is skipped
    }
  }
  return out.sort((a, b) => a.createdAt - b.createdAt)
}

function saveWatch(db: Db, workspaceId: string, w: Watch): void {
  ensure(db)
  db.prepare(
    'INSERT INTO conductor_watches (workspaceId, id, data) VALUES (?, ?, ?) ON CONFLICT(workspaceId, id) DO UPDATE SET data = excluded.data'
  ).run(workspaceId, w.id, JSON.stringify(w))
}

function dropWatch(db: Db, workspaceId: string, id: string): boolean {
  ensure(db)
  return (
    db
      .prepare('DELETE FROM conductor_watches WHERE workspaceId = ? AND id = ?')
      .run(workspaceId, id).changes > 0
  )
}

function ensureClosed(db: Db): void {
  db.exec(`CREATE TABLE IF NOT EXISTS conductor_closed_promises (
    workspaceId TEXT NOT NULL,
    key TEXT NOT NULL,
    what TEXT NOT NULL,
    doneWhen TEXT NOT NULL DEFAULT '',
    closedAt INTEGER NOT NULL,
    PRIMARY KEY (workspaceId, key)
  )`)
}

/** How long a closed promise still retires the watches that were for it. */
export const CLOSED_PROMISE_KEEP_MS = 48 * 3_600_000

/** A promise was closed: kept a while, so a watch set for it is retired instead of firing. */
export function recordClosedPromise(
  db: Db,
  workspaceId: string,
  p: { key: string; what: string; doneWhen?: string },
  at = Date.now()
): void {
  ensureClosed(db)
  db.prepare(
    'INSERT INTO conductor_closed_promises (workspaceId, key, what, doneWhen, closedAt) VALUES (?, ?, ?, ?, ?) ON CONFLICT(workspaceId, key) DO UPDATE SET what = excluded.what, doneWhen = excluded.doneWhen, closedAt = excluded.closedAt'
  ).run(workspaceId, p.key, p.what, p.doneWhen ?? '', at)
  db.prepare('DELETE FROM conductor_closed_promises WHERE closedAt < ?').run(at - CLOSED_PROMISE_KEEP_MS)
}

export function closedPromises(db: Db, workspaceId: string, now = Date.now()): PromiseRef[] {
  ensureClosed(db)
  return (
    db
      .prepare('SELECT key, what, doneWhen FROM conductor_closed_promises WHERE workspaceId = ? AND closedAt >= ?')
      .all(workspaceId, now - CLOSED_PROMISE_KEEP_MS) as { key: string; what: string; doneWhen: string }[]
  ).map((r) => ({ ...r, open: false }))
}

/**
 * Drop the watches that were for a promise just closed (it shares their subject), silently.
 * Returns what was dropped.
 */
export function retireWatchesFor(
  db: Db,
  workspaceId: string,
  open: PromiseRef[],
  now = Date.now()
): Watch[] {
  const refs = [...open, ...closedPromises(db, workspaceId, now)]
  const gone: Watch[] = []
  for (const w of listWatches(db, workspaceId)) {
    const why = staleWatch(w, { agent: () => ({ working: false, idleSince: null }), promises: refs })
    if (why) {
      dropWatch(db, workspaceId, w.id)
      gone.push(w)
    }
  }
  return gone
}

/** Add a watch (same condition again replaces it: new words, repeat flag). */
export function addWatch(
  db: Db,
  workspaceId: string,
  cond: WatchCond,
  then: string,
  opts: { repeat?: boolean; now?: number } = {}
): Watch {
  const w: Watch = {
    id: watchKey(cond),
    cond,
    then: then.trim(),
    createdAt: opts.now ?? Date.now(),
    ...(opts.repeat ? { repeat: true } : {})
  }
  // "#146 idle 10 min" replaces "#146 idle 5 min": one reminder per agent and kind.
  for (const old of supersededBy(listWatches(db, workspaceId), w)) dropWatch(db, workspaceId, old.id)
  saveWatch(db, workspaceId, w)
  return w
}

/** Cancel by id or by the condition's words ("load < 30"). */
export function cancelWatch(db: Db, workspaceId: string, which: string): Watch | null {
  const w = listWatches(db, workspaceId).find(
    (x) =>
      x.id === which || describeCond(x.cond) === which.trim() || x.id === `watch: ${which.trim()}`
  )
  if (!w) return null
  dropWatch(db, workspaceId, w.id)
  return w
}

/** The lines for the Main's state block. */
export function describeWatches(list: Watch[]): string {
  if (!list.length) return ''
  return `Open watches (Superagent checks these itself and wakes you when one comes true; conductor_cancel_watch removes one):\n${list
    .map((w) => `- ⏱ ${describeCond(w.cond)} → ${w.then}${w.repeat ? ' (repeats)' : ''}`)
    .join('\n')}`
}

/** A heartbeat only for a project that had real activity (a turn, a message) this recently. */
export const ACTIVE_WITHIN_MS = 6 * 3_600_000
/** An agent sent on for the build slot is not sent again for this long. */
export const RESUME_COOLDOWN_MS = 10 * 60_000

export interface Watcher {
  tick: () => Promise<void>
  /** An event of a chat's agent: turn ends and messages count as activity. */
  onEvent: (chatId: string, kind: string) => void
  start: (intervalMs?: number) => void
  stop: () => void
  /** Agents queued for the build slot (oldest first) and the ones sent on, per project. */
  slot: (workspaceId: string) => { waiting: string[]; holders: string[] }
}

export function createWatcher(deps: WatchDeps): Watcher {
  const lastTurnEnd = new Map<string, number>()
  /** Last activity per Main chat id. */
  const activity = new Map<string, number>()
  const lastBeat = new Map<string, string>()
  const queues = new Map<string, SlotQueue>()
  const resumedAt = new Map<string, number>()
  /** Chats whose events count for a Main (filled each tick). */
  const mainOf = new Map<string, string>()
  let timer: ReturnType<typeof setInterval> | null = null
  let running = false

  const bump = (mainId: string): void => {
    activity.set(mainId, deps.now())
  }

  async function tickOne(c: { workspaceId: string; chatId: string }, load1: number): Promise<void> {
    const db = deps.db()
    const now = deps.now()
    mainOf.set(c.chatId, c.chatId)
    const watches0 = listWatches(db, c.workspaceId)
    const withGit = watches0.some((w) => w.cond.kind === 'on-main')
    const agents = deps.agents(c.workspaceId, withGit)
    for (const a of agents) mainOf.set(a.chatId, c.chatId)
    const byTicket = new Map<number, WatchAgent>()
    for (const a of agents) if (a.ticket != null) byTicket.set(a.ticket, a)
    const facts: WatchFacts = {
      now,
      load1,
      agent: (t) => {
        const a = byTicket.get(t)
        if (!a) return undefined
        return { ...a, idleSince: a.working ? null : (lastTurnEnd.get(a.chatId) ?? a.idleSince) }
      }
    }

    // 0. Stale reminders go silently, before anything can fire: a watch whose agents are all
    // closed or whose promise was closed, and a promise whose agents are all closed.
    const open = deps.openPromises?.(c.workspaceId) ?? []
    for (const p of open)
      if (deps.closePromise && promiseSuperseded(p.waitingOn, facts.agent)) {
        deps.closePromise(c.workspaceId, p.key, 'every agent it waited on is closed')
        deps.log?.(c.workspaceId, `promise closed (superseded): ${p.what}`)
      }
    const refs: PromiseRef[] = [
      ...(deps.openPromises?.(c.workspaceId) ?? []).map((p) => ({ ...p, open: true })),
      ...closedPromises(db, c.workspaceId, now)
    ]
    let watches = listWatches(db, c.workspaceId)
    const stale = watches
      .map((w) => ({ w, why: staleWatch(w, { agent: facts.agent, promises: refs }) }))
      .filter((x): x is { w: Watch; why: string } => !!x.why)
    if (stale.length) {
      for (const { w, why } of stale) {
        dropWatch(db, c.workspaceId, w.id)
        deps.log?.(c.workspaceId, `watch retired (${why}): ${describeCond(w.cond)}`)
      }
      watches = listWatches(db, c.workspaceId)
      deps.changed(c.workspaceId)
    }

    const mainBusy = deps.isGenerating(c.chatId)
    // 1. Watches. A wake-up waits while Main is mid-turn or the person types: it fires next tick.
    if (watches.length) {
      const r = checkWatches(watches, facts)
      if (r.fired.length || r.expired.length) {
        if (mainBusy || deps.typing(c.chatId)) {
          // try again next tick, nothing changes
        } else {
          for (const w of watches)
            if (!r.keep.some((k) => k.id === w.id)) dropWatch(db, c.workspaceId, w.id)
          for (const w of r.keep) saveWatch(db, c.workspaceId, w)
          for (const w of r.fired) await deps.send(c.chatId, watchMessage(w, facts))
          if (r.expired.length) await deps.send(c.chatId, expiredMessage(r.expired))
          bump(c.chatId)
          deps.changed(c.workspaceId)
        }
      } else if (r.changed) {
        for (const w of r.keep) saveWatch(db, c.workspaceId, w)
      }
    }

    // 2. The build-slot queue: agents that wait on the load are sent on, oldest first, one per tick,
    // up to the gate's slots at a time.
    // One just sent on that stops on the load again waits a while before it is sent again.
    const waitingNow = agents
      .filter((a) => !a.closed && !a.working && waitsOnLoad(a.state, a.stateWhy))
      .filter((a) => now - (resumedAt.get(a.chatId) ?? 0) > RESUME_COOLDOWN_MS)
      .map((a) => a.chatId)
    const q0 = queues.get(c.workspaceId) ?? { waiting: [], holders: [] }
    const step = stepSlotQueue(q0, {
      now,
      load1,
      waitingNow,
      working: (id) => deps.isGenerating(id),
      below: (deps.slotOpen ? deps.slotOpen(load1) : load1 < SLOT_LOAD_BELOW)
        ? Infinity
        : -Infinity,
      max: deps.slotMax?.() ?? 1,
      endedAfter: (id, t) => (lastTurnEnd.get(id) ?? 0) > t
    })
    queues.set(c.workspaceId, step.queue)
    if (step.resume) {
      resumedAt.set(step.resume, now)
      await deps.send(step.resume, resumeMessage(load1))
      bump(c.chatId)
      deps.changed(c.workspaceId)
    }

    // 3. The heartbeat: something waits, nothing happened for 10 minutes, once per state of things.
    let tidied: string | null = null
    try {
      tidied = (await deps.tidy?.(c.workspaceId)) ?? null
    } catch {
      // the store is gone (quitting)
    }
    // Waiting means a real wait: an agent that only stopped (Stopped) is not listed.
    const waiting = agents
      .filter((a) => !a.closed && !a.working && a.state === 'waiting')
      .map((a) => ({ ticket: a.ticket, title: a.title, why: a.stateWhy || 'not finished' }))
    // Only a project that has been at work since launch: a dormant one is never woken.
    const last = activity.get(c.chatId)
    if (last == null || now - last > ACTIVE_WITHIN_MS) return
    const beat = heartbeatDecision({
      now: deps.now(),
      lastActivity: last,
      promises: deps.promises(c.workspaceId),
      waiting,
      load1,
      mainBusy: deps.isGenerating(c.chatId),
      typing: deps.typing(c.chatId),
      lastSig: lastBeat.get(c.chatId) ?? null,
      ...(tidied ? { tidied } : {})
    })
    if (beat.send) {
      lastBeat.set(c.chatId, beat.sig)
      await deps.send(c.chatId, beat.text)
      bump(c.chatId)
    }
  }

  async function tick(): Promise<void> {
    if (running) return
    running = true
    try {
      const list = deps.conductors()
      if (!list.length) return
      const load1 = deps.load()
      for (const c of list) {
        try {
          await tickOne(c, load1)
        } catch {
          // one project's trouble never stops the others
        }
      }
    } finally {
      running = false
    }
  }

  return {
    tick,
    onEvent(chatId, kind) {
      if (kind === 'turn_end') lastTurnEnd.set(chatId, deps.now())
      if (kind !== 'turn_end' && kind !== 'user') return
      const main = mainOf.get(chatId)
      if (main) bump(main)
    },
    start(intervalMs = 30_000) {
      if (timer) return
      timer = setInterval(() => void tick(), intervalMs)
      timer.unref?.()
    },
    stop() {
      if (timer) clearInterval(timer)
      timer = null
    },
    slot(workspaceId) {
      const q = queues.get(workspaceId)
      return {
        waiting: q?.waiting.map((w) => w.chatId) ?? [],
        holders: q?.holders.map((h) => h.chatId) ?? []
      }
    }
  }
}
