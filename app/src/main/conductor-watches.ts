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
  newFacts,
  resumeMessage,
  silentFacts,
  SLOT_LOAD_BELOW,
  stepSlotQueue,
  withTold,
  waitsOnLoad,
  watchKey,
  watchMessage,
  type AgentFacts,
  type SlotQueue,
  type WakeFact,
  type WakeTold,
  type Watch,
  type WatchCond,
  type WatchFacts
} from '../shared/conductor-watch'
import {
  afterFix,
  fixerBrief,
  prNotice,
  prStep,
  tailLog,
  type PrFacts
} from '../shared/pr-autofix'
import { isNetworkFailure } from '../shared/network-failure'
import {
  GAPS_KEPT,
  shouldTell,
  silenceOf,
  silentMessage,
  type SilentAgent
} from '../shared/supervision'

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
  /** For supervision (shared/supervision.ts); left out, an agent is judged on its state alone. */
  needsPerson?: boolean
  handMarked?: boolean
  held?: boolean
  background?: number
  /** The person (or Main) pressed Stop on it: theirs to restart. */
  stopped?: boolean
  /** A promise or an open wait is about it. Left out: every waiting agent counts. */
  tracked?: boolean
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
  /** Agents the watchdog revived or gave up on (the heartbeat lists them). */
  revivals?: (workspaceId: string) => { ticket: number | null; title: string; note: string; gaveUp: boolean }[]
  isGenerating: (chatId: string) => boolean
  /** The person is typing to this chat (a draft written in the last two minutes). */
  typing: (chatId: string) => boolean
  /** The open promises' `what`. */
  promises: (workspaceId: string) => string[]
  send: (chatId: string, text: string) => Promise<{ ok: boolean }>
  /** The Conductor view should re-read (a watch was added, fired or cancelled). */
  changed: (workspaceId: string) => void
  /** The open promises in full (to close superseded ones and link watches to them). */
  openPromises?: (
    workspaceId: string
  ) => { key: string; what: string; waitingOn: string; doneWhen: string }[]
  /** Close a promise silently (superseded); the store records it as closed. */
  closePromise?: (workspaceId: string, key: string, why: string) => void
  /**
   * Superagent tidies by itself (rules v10): closes the finished reviewers and agents whose change
   * landed or was replaced. Returns one line on what it did, or null.
   */
  tidy?: (workspaceId: string) => string | null | Promise<string | null>
  /**
   * Ready to check is the Conductor's to check (shared/ready-check.ts): the next few Ready agents for Main,
   * with `sent` to call once the message went. Null when there is none to hand over now.
   */
  readyChecks?: (workspaceId: string) => { text: string; chatIds: string[]; sent: () => void } | null
  /** Log what was closed and why (agent-log). */
  log?: (workspaceId: string, what: string) => void
  /**
   * A pause between two ticks longer than this means the Mac slept (or the app was frozen): the
   * heartbeat starts over, and agents get WAKE_GRACE_MS to report before Main hears they are quiet.
   * Left out: not looked for (tests that jump the clock).
   */
  wakeGapMs?: number
  /**
   * The GitHub facts of a watched PR (main/pr-autofix.ts: gh, cached). Null when gh is missing,
   * signed out or the call failed: the watch just waits.
   */
  pr?: (cwd: string, pr: number) => Promise<PrFacts | null>
  /** The redacted tail of a failed run's log (main/pr-autofix.ts), for the fixer's brief. */
  prLog?: (cwd: string, f: PrFacts) => Promise<string | undefined>
}

function ensureBeats(db: Db): void {
  db.exec(`CREATE TABLE IF NOT EXISTS conductor_beats (
    chatId TEXT PRIMARY KEY,
    sig TEXT NOT NULL,
    at INTEGER NOT NULL
  )`)
}

/** The signature of the last heartbeat this Main got, kept across restarts. */
export function readBeat(db: Db, chatId: string): string | null {
  try {
    ensureBeats(db)
    const row = db.prepare('SELECT sig FROM conductor_beats WHERE chatId = ?').get(chatId) as
      | { sig: string }
      | undefined
    return row?.sig ?? null
  } catch {
    return null
  }
}

function writeBeat(db: Db, chatId: string, sig: string, at: number): void {
  try {
    ensureBeats(db)
    db.prepare(
      'INSERT INTO conductor_beats (chatId, sig, at) VALUES (?, ?, ?) ON CONFLICT(chatId) DO UPDATE SET sig = excluded.sig, at = excluded.at'
    ).run(chatId, sig, at)
  } catch {
    // a store that cannot be written only means the next heartbeat may repeat
  }
}

/** What this Main was told and when (shared/conductor-watch.ts `WakeFact`), kept across restarts beside its heartbeat. */
export function readTold(db: Db, chatId: string): WakeTold {
  try {
    return JSON.parse(readBeat(db, `told:${chatId}`) ?? '{}') as WakeTold
  } catch {
    return {}
  }
}

export function writeTold(db: Db, chatId: string, told: WakeTold, at: number): void {
  writeBeat(db, `told:${chatId}`, JSON.stringify(told), at)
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
  db.prepare('DELETE FROM conductor_closed_promises WHERE closedAt < ?').run(
    at - CLOSED_PROMISE_KEEP_MS
  )
}

export function closedPromises(db: Db, workspaceId: string, now = Date.now()): PromiseRef[] {
  ensureClosed(db)
  return (
    db
      .prepare(
        'SELECT key, what, doneWhen FROM conductor_closed_promises WHERE workspaceId = ? AND closedAt >= ?'
      )
      .all(workspaceId, now - CLOSED_PROMISE_KEEP_MS) as {
      key: string
      what: string
      doneWhen: string
    }[]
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
    const why = staleWatch(w, {
      agent: () => ({ working: false, idleSince: null }),
      promises: refs
    })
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
  for (const old of supersededBy(listWatches(db, workspaceId), w))
    dropWatch(db, workspaceId, old.id)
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
  onEvent: (chatId: string, kind: string, data?: { ok?: boolean; text?: string }) => void
  /** The Mac woke up (power resume, or the network came back): look at everything now. */
  catchUp: () => Promise<void>
  start: (intervalMs?: number) => void
  stop: () => void
  /** Agents queued for the build slot (oldest first) and the ones sent on, per project. */
  slot: (workspaceId: string) => { waiting: string[]; holders: string[] }
}

export function createWatcher(deps: WatchDeps): Watcher {
  const lastTurnEnd = new Map<string, number>()
  /** Last activity per Main chat id. */
  const activity = new Map<string, number>()
  /** The last heartbeat each Main got (its signature), also kept in the db across restarts. */
  const lastBeat = new Map<string, string>()
  /** Per agent: the gaps between its turn ends, how its last turn ended, and the level Main was told. */
  const gaps = new Map<string, number[]>()
  const lastEnd = new Map<string, { failed: boolean; network: boolean }>()
  const lastText = new Map<string, string>()
  const told = new Map<string, number>()
  let wokeAt: number | null = deps.now()
  let lastTickAt: number | null = null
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
          const firing = new Set(r.fired.map((w) => w.id))
          // Rearming is local; disarming/removing a fired watch waits for accepted delivery.
          for (const w of r.keep) if (!firing.has(w.id)) saveWatch(db, c.workspaceId, w)
          for (const w of r.fired) {
            const sent = await deps.send(c.chatId, watchMessage(w, facts)).catch(() => ({ ok: false }))
            if (!sent.ok) continue
            const kept = r.keep.find((k) => k.id === w.id)
            // Cancelled while its message went out: it stays cancelled.
            if (kept) listWatches(db, c.workspaceId).some((x) => x.id === w.id) && saveWatch(db, c.workspaceId, kept)
            else dropWatch(db, c.workspaceId, w.id)
          }
          if (r.expired.length) {
            const sent = await deps.send(c.chatId, expiredMessage(r.expired)).catch(() => ({ ok: false }))
            if (sent.ok) for (const w of r.expired) dropWatch(db, c.workspaceId, w.id)
          }
          bump(c.chatId)
          deps.changed(c.workspaceId)
        }
      } else if (r.changed) {
        for (const w of r.keep) saveWatch(db, c.workspaceId, w)
      }
    }

    // 1b. PR auto-fix (shared/pr-autofix.ts): CI failed on a new head sha → Main spawns ONE fixer.
    // Rounds, the same-failure stop and the wall clock are counted here, in code.
    if (deps.pr && !mainBusy && !deps.typing(c.chatId)) {
      for (const w of listWatches(db, c.workspaceId)) {
        if (w.cond.kind !== 'pr-needs-fix') continue
        const cond = w.cond
        let f: PrFacts | null = null
        try {
          f = await deps.pr(cond.cwd, cond.pr)
        } catch {
          f = null
        }
        if (!f) continue
        const action = prStep(cond, f, now)
        if (action.kind === 'wait') continue
        let brief: string | undefined
        if (action.kind === 'fix') {
          const log = await deps.prLog?.(cond.cwd, f).catch(() => undefined)
          const withLog = { ...f, logTail: log ? tailLog(log) : f.logTail }
          brief = fixerBrief(withLog, action.round)
          f = withLog
        }
        const text = prNotice(action, f, brief)
        if (!text) continue
        const sent = await deps.send(c.chatId, text).catch(() => ({ ok: false }))
        if (!sent.ok) continue
        // A fix keeps the watch (re-armed on the next head sha); stop / green / ended close it.
        if (action.kind === 'fix') saveWatch(db, c.workspaceId, { ...w, cond: afterFix(cond, f) })
        else dropWatch(db, c.workspaceId, w.id)
        deps.log?.(c.workspaceId, `pr watch #${cond.pr}: ${action.kind}`)
        bump(c.chatId)
        deps.changed(c.workspaceId)
        break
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

    // 2b. Supervision: work that holds something unfinished and went quiet for much longer than its
    // own rhythm. No event drives this; the clock does (shared/supervision.ts).
    if (!mainBusy && !deps.typing(c.chatId)) {
      const silent: SilentAgent[] = []
      const facts: WakeFact[] = []
      const known = readTold(db, c.chatId)
      const levels: [string, number][] = []
      for (const a of agents) {
        const end = lastEnd.get(a.chatId)
        const endedAt = lastTurnEnd.get(a.chatId) ?? (a.working ? null : a.idleSince)
        const s = silenceOf({
          now,
          closed: !!a.closed,
          working: a.working,
          state: a.state ?? 'idle',
          why: a.stateWhy,
          needsPerson: !!a.needsPerson,
          handMarked: !!a.handMarked || !!a.stopped,
          held: !!a.held,
          endedAt,
          gaps: gaps.get(a.chatId) ?? [],
          lastFailed: !!end?.failed,
          lastNetwork: !!end?.network,
          background: a.background ?? 0,
          tracked: a.tracked ?? true,
          wokeAt
        })
        if (!shouldTell(s, told.get(a.chatId) ?? 0) || !s) continue
        const waitsOn = a.stateWhy && a.state === 'waiting' ? a.stateWhy : undefined
        // Still waiting on the same person, hour or Apple review: Main knows. Anything else is told as often as before.
        const fact = silentFacts([{ chatId: a.chatId, ticket: a.ticket, title: a.title, waitsOn, endedAt: endedAt ?? 0, failed: !!end?.failed, level: s.level }], now)
        if (!newFacts(fact, known, now).length) continue
        facts.push(...fact)
        const said = (lastText.get(a.chatId) ?? '').replace(/\s+/g, ' ').trim()
        silent.push({
          ticket: a.ticket,
          title: a.title,
          silence: s,
          waitsOn,
          last: said ? (said.length > 140 ? `${said.slice(0, 137)}…` : said) : undefined,
          retrying: s.network
        })
        levels.push([a.chatId, s.level])
      }
      if (silent.length) {
        // Marked told only once it went: Main's own turn fails while the network is down, and the
        // notice must still be there when it is back.
        const r = await deps.send(c.chatId, silentMessage(silent)).catch(() => ({ ok: false }))
        if (r.ok) {
          for (const [id, level] of levels) told.set(id, level)
          writeTold(db, c.chatId, withTold(facts, readTold(db, c.chatId), now), now)
          deps.log?.(
            c.workspaceId,
            `stalled work told to Main: ${silent.map((x) => (x.ticket != null ? `#${x.ticket}` : x.title)).join(', ')}`
          )
          bump(c.chatId)
          deps.changed(c.workspaceId)
        }
      }
    }

    // 3. The heartbeat: something waits, nothing happened for 10 minutes, once per state of things.
    let tidied: string | null = null
    try {
      tidied = (await deps.tidy?.(c.workspaceId)) ?? null
    } catch {
      // the store is gone (quitting)
    }

    // 2d. Ready to check is checked by the Conductor, not the person (2026-12-18): a few at a time, the
    // backlog too (an old project's pile is cleared without the person asking), never while Main works
    // or the person types to it.
    let readyHanded: Set<string> | null = null
    if (deps.readyChecks && !deps.isGenerating(c.chatId) && !deps.typing(c.chatId)) {
      let batch: { text: string; chatIds: string[]; sent: () => void } | null = null
      try {
        batch = deps.readyChecks(c.workspaceId)
      } catch {
        batch = null
      }
      if (batch) {
        const r = await deps.send(c.chatId, batch.text).catch(() => ({ ok: false }))
        if (r.ok) {
          batch.sent()
          readyHanded = new Set(batch.chatIds)
          deps.log?.(c.workspaceId, `ready to check handed to Main: ${batch.chatIds.length}`)
          bump(c.chatId)
          deps.changed(c.workspaceId)
        }
      }
    }
    // Waiting means a real wait: an agent that only stopped (Stopped) is not listed.
    const waiting = agents
      .filter((a) => !a.closed && !a.working && a.state === 'waiting')
      .map((a) => ({ ticket: a.ticket, title: a.title, why: a.stateWhy || 'not finished' }))
    // What agents left for the person: the Conductor picks up whatever an agent can do (PICK_UP_RULE).
    const ready = agents
      .filter((a) => !a.closed && !a.working && a.state === 'ready' && !readyHanded?.has(a.chatId))
      .map((a) => ({ ticket: a.ticket, title: a.title, why: a.stateWhy || 'ready to check' }))
    // Only a project that has been at work since launch: a dormant one is never woken.
    const last = activity.get(c.chatId)
    if (last == null || now - last > ACTIVE_WITHIN_MS) return
    const beat = heartbeatDecision({
      now: deps.now(),
      lastActivity: last,
      promises: deps.promises(c.workspaceId),
      waiting,
      ready,
      revived: deps.revivals?.(c.workspaceId) ?? [],
      ...(process.env.COVE_USER_DATA && Number(process.env.COVE_E2E_HEARTBEAT_MS) > 0
        ? { afterMs: Number(process.env.COVE_E2E_HEARTBEAT_MS) }
        : {}),
      load1,
      mainBusy: deps.isGenerating(c.chatId),
      typing: deps.typing(c.chatId),
      lastSig: lastBeat.get(c.chatId) ?? readBeat(db, c.chatId),
      ...(tidied ? { tidied } : {})
    })
    if (beat.send) {
      const r = await deps.send(c.chatId, beat.text).catch(() => ({ ok: false }))
      // Only a heartbeat that reached Main counts as told (a failed send is tried again).
      if (r.ok) {
        lastBeat.set(c.chatId, beat.sig)
        writeBeat(db, c.chatId, beat.sig, now)
      }
      bump(c.chatId)
    }
  }

  function woke(): void {
    wokeAt = deps.now()
    // The last heartbeat's list is kept: after a sleep (or a tick slowed past wakeGapMs on a busy
    // Mac, which this also catches) an identical list is still nothing new for Main.
  }

  async function tick(): Promise<void> {
    if (running) return
    running = true
    try {
      const t = deps.now()
      if (deps.wakeGapMs && lastTickAt != null && t - lastTickAt > deps.wakeGapMs) woke()
      lastTickAt = t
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
    async catchUp() {
      woke()
      lastTickAt = deps.now()
      await tick()
    },
    onEvent(chatId, kind, data) {
      if (kind === 'user') lastText.delete(chatId)
      if (kind === 'assistant' && data?.text) lastText.set(chatId, data.text)
      if (kind === 'turn_end') {
        const t = deps.now()
        const prev = lastTurnEnd.get(chatId)
        if (prev != null)
          gaps.set(chatId, [...(gaps.get(chatId) ?? []), t - prev].slice(-GAPS_KEPT))
        const network = isNetworkFailure(lastText.get(chatId))
        lastEnd.set(chatId, { failed: data?.ok === false || network, network })
        told.delete(chatId)
        lastTurnEnd.set(chatId, t)
      }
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
