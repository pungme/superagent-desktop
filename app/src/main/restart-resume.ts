import { isKnownIncognito } from './incognito-ids'
import { kvDel, kvGet, kvSet } from './store'
import {
  parseSnapshot,
  pickRestartResumes,
  RESTART_LOAD_WAIT_MS,
  RESTART_STAGGER_MS,
  type RestartFacts,
  type RunningChat,
  type RunningSnapshot
} from '../shared/restart-resume'

/**
 * Agents that were working when Superagent quit, restarted for an update or crashed are sent on
 * when it starts again (shared/restart-resume.ts has the rule). This file keeps the snapshot of
 * working chats in the store, reads it once on start, and resumes the picked chats one at a time.
 *
 * No Electron import: a unit test drives it with a fake store and fake timers.
 */

/** The snapshot of working chats (rewritten while the app runs, frozen at quit). */
export const RUNNING_KEY = 'restartResume.running'
/** What the updater wrote before 2026-11-30 (a restart for an update only). Still read once. */
const LEGACY_KEY = 'resumeAfterUpdate'
/** Automatic resumes per chat since the person last wrote to it, across restarts. */
const COUNTS_KEY = 'restartResume.counts'
const HEARTBEAT_MS = 30_000

let runningProbe: () => RunningChat[] = () => []
/** index.ts hands in which chats are working now (turn running or background tasks alive). */
export function setRunningProbe(fn: () => RunningChat[]): void {
  // An incognito chat ends with the quit, and the words it promised are not written down.
  runningProbe = () => fn().filter((c) => !isKnownIncognito(c.chatId))
}

let frozen = false
let lastWritten = ''
let heartbeat: ReturnType<typeof setInterval> | null = null
let debounce: ReturnType<typeof setTimeout> | null = null

function write(now: number, clean: boolean): RunningChat[] {
  let chats: RunningChat[]
  try {
    chats = runningProbe()
  } catch {
    return []
  }
  const body = JSON.stringify(chats)
  try {
    if (!chats.length) {
      // Nothing working: nothing to resume after a crash either.
      if (lastWritten !== '[]') kvDel(RUNNING_KEY)
    } else {
      kvSet(RUNNING_KEY, JSON.stringify({ at: now, clean, chats } satisfies RunningSnapshot))
    }
    lastWritten = body
  } catch {
    // the store is closing
  }
  return chats
}

/**
 * Keep the snapshot current: every HEARTBEAT_MS, and a second after a turn starts or ends
 * (`noteActivity`). Call after `takeInterrupted`, which reads the last run's snapshot.
 */
export function startRunningSnapshot(now: () => number = Date.now): void {
  frozen = false
  if (heartbeat) clearInterval(heartbeat)
  heartbeat = setInterval(() => {
    if (!frozen) write(now(), false)
  }, HEARTBEAT_MS)
  ;(heartbeat as { unref?: () => void }).unref?.()
}

/** A turn started or ended: write the snapshot soon (debounced). */
export function noteActivity(now: () => number = Date.now): void {
  if (frozen || debounce) return
  debounce = setTimeout(() => {
    debounce = null
    if (!frozen) write(now(), false)
  }, 1_000)
  ;(debounce as { unref?: () => void }).unref?.()
}

/**
 * The app is quitting (any quit: Cmd-Q, Restart to update, compact): write down the working chats
 * a last time and stop writing, so the agents dying right after do not empty the note. Safe to call
 * more than once (the updater calls it, then will-quit does).
 */
export function recordInterrupted(now = Date.now()): string[] {
  if (frozen) {
    const snap = parseSnapshot(safeGet(RUNNING_KEY))
    return snap ? snap.chats.map((c) => c.chatId) : []
  }
  const chats = write(now, true)
  frozen = true
  if (heartbeat) clearInterval(heartbeat)
  heartbeat = null
  if (debounce) clearTimeout(debounce)
  debounce = null
  return chats.map((c) => c.chatId)
}

function safeGet(key: string): string | undefined {
  try {
    return kvGet(key) ?? undefined
  } catch {
    return undefined
  }
}

/** Read and clear the last run's note: once, however many starts follow. */
export function takeInterrupted(): RunningSnapshot | null {
  const snap = parseSnapshot(safeGet(RUNNING_KEY))
  const legacy = parseSnapshot(safeGet(LEGACY_KEY))
  try {
    kvDel(RUNNING_KEY)
    kvDel(LEGACY_KEY)
  } catch {
    // no store
  }
  lastWritten = ''
  if (!snap) return legacy
  if (!legacy) return snap
  // An older build's updater wrote one and this build's quit the other: both, newest time.
  return {
    at: Math.max(snap.at, legacy.at),
    clean: snap.clean || legacy.clean,
    chats: [...snap.chats, ...legacy.chats]
  }
}

function readCounts(): Record<string, number> {
  try {
    const v = JSON.parse(safeGet(COUNTS_KEY) ?? '{}') as Record<string, unknown>
    const out: Record<string, number> = {}
    for (const [k, n] of Object.entries(v)) if (typeof n === 'number') out[k] = n
    return out
  } catch {
    return {}
  }
}

/** Automatic resumes of a chat since the person last wrote to it. */
export function resumesOf(chatId: string): number {
  return readCounts()[chatId] ?? 0
}

/** One more automatic resume (a restart's here; the stall watcher keeps its own in memory). */
export function countResume(chatId: string): number {
  const c = readCounts()
  c[chatId] = (c[chatId] ?? 0) + 1
  try {
    kvSet(COUNTS_KEY, JSON.stringify(c))
  } catch {
    // no store
  }
  return c[chatId]
}

/** The person (or Main) wrote to it: a new request, a new count. */
export function personWrote(chatId: string): void {
  const c = readCounts()
  if (!(chatId in c)) return
  delete c[chatId]
  try {
    kvSet(COUNTS_KEY, JSON.stringify(c))
  } catch {
    // no store
  }
}

/** Chats picked on start and not yet sent on: their cards already say Working. */
const queued = new Set<string>()
/** Sent on a moment ago, before their agent's turn shows: Working too. */
const sentAt = new Map<string, number>()

export function restartPending(chatId: string, now = Date.now()): boolean {
  if (queued.has(chatId)) return true
  const at = sentAt.get(chatId)
  return at !== undefined && now - at < 30_000
}

/** Its resumed turn started (the notice reached it): from now on its own turn says Working. */
export function restartTurnStarted(chatId: string): void {
  sentAt.delete(chatId)
}

export interface RestartDeps {
  now: () => number
  facts: (chatId: string) => RestartFacts
  /** A Conductor agent (gets the Conductor's words) or a plain chat. */
  isWorker: (chatId: string) => boolean
  /** Deliver the notice, marked as Superagent's (account selection happens there). */
  send: (chatId: string, worker: boolean, promised: string[]) => Promise<{ ok: boolean }>
  /** The Mac is busy (governor's hold-back): the next resume waits. */
  loaded: () => boolean
  sleep: (ms: number) => Promise<void>
  /** Something changed for this chat: its card reads again. */
  changed?: (chatId: string) => void
  log?: (line: string) => void
}

/**
 * Resume the picked chats of a snapshot, one at a time: STAGGER between two, and while the Mac is
 * busy each waits up to RESTART_LOAD_WAIT_MS. Each is judged again right before its turn (the
 * person may have stopped, answered or marked it in the meantime). Returns the chats sent on.
 */
export async function resumeFromSnapshot(
  snap: RunningSnapshot | null,
  deps: RestartDeps
): Promise<string[]> {
  const picked = pickRestartResumes(snap, deps.now(), deps.facts)
  for (const s of picked.skipped)
    deps.log?.(`restart: left ${s.chatId.slice(0, 8)} alone (${s.why})`)
  if (!picked.resume.length) return []
  deps.log?.(
    `restart: resuming ${picked.resume.length} chat(s) (${snap?.clean ? 'after a quit' : 'after a crash'})`
  )
  for (const id of picked.resume) {
    queued.add(id)
    deps.changed?.(id)
  }
  const done: string[] = []
  try {
    for (let i = 0; i < picked.resume.length; i++) {
      const id = picked.resume[i]
      if (i > 0) await deps.sleep(RESTART_STAGGER_MS)
      const waitUntil = deps.now() + RESTART_LOAD_WAIT_MS
      while (deps.loaded() && deps.now() < waitUntil) await deps.sleep(10_000)
      // Again now: the person may have stopped, answered, marked or written to it meanwhile.
      const again = pickRestartResumes(
        { at: deps.now(), clean: true, chats: [{ chatId: id }] },
        deps.now(),
        deps.facts
      )
      queued.delete(id)
      if (!again.resume.length) {
        deps.log?.(`restart: ${id.slice(0, 8)} not resumed after all (${again.skipped[0]?.why})`)
        deps.changed?.(id)
        continue
      }
      const worker = deps.isWorker(id)
      const kept = snap?.chats.find((c) => c.chatId === id && Array.isArray(c.promised))?.promised
      const promised = (kept ?? []).filter((t) => typeof t === 'string')
      sentAt.set(id, deps.now())
      const r = await deps.send(id, worker, promised).catch(() => ({ ok: false }))
      if (!r.ok) {
        sentAt.delete(id)
        deps.log?.(`restart: ${id.slice(0, 8)} could not be resumed`)
        deps.changed?.(id)
        continue
      }
      countResume(id)
      done.push(id)
      deps.log?.(`restart: resumed ${id.slice(0, 8)}${worker ? ' (Conductor agent)' : ''}`)
      deps.changed?.(id)
    }
  } finally {
    for (const id of picked.resume) queued.delete(id)
  }
  return done
}

export function _resetRestartResumeForTests(): void {
  frozen = false
  lastWritten = ''
  if (heartbeat) clearInterval(heartbeat)
  heartbeat = null
  if (debounce) clearTimeout(debounce)
  debounce = null
  queued.clear()
  sentAt.clear()
}
