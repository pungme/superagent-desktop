/**
 * Agents pick up where they were when Superagent comes back after a quit, a restart for an update
 * or a crash ("When restart superagent, the agent should resume", 2026-11-30).
 *
 * While the app runs, main/restart-resume.ts keeps a snapshot of the chats that are working (a turn
 * running, or live background tasks of theirs) in the store, rewritten on every turn start/end and
 * every 30 s. A clean quit writes it a last time and freezes it (before the agents are killed, so
 * their dying turns do not empty it); a crash or force quit leaves the last one written, which is
 * the same thing: "was working with no end record". On the next start each chat in it is judged
 * here, and the ones picked get a continue-from-where-you-stopped notice, one at a time.
 *
 * The same limits as the stall resume (shared/conductor-stall.ts): never the person's to restart
 * (Stop, an open permission or ask block, a hand mark such as Later), never closed, never with
 * keep-going off, and at most MAX_STALL_RESUMES automatic resumes per request (counted across
 * restarts; a message from the person starts a new count).
 */
import { MAX_STALL_RESUMES } from './conductor-stall'
import { NO_SELF_ANSWER } from './awaits-person'

/** A restart longer than this ago is not "the app restarted under it": old work is not woken. */
export const RESTART_WINDOW_MS = 12 * 60 * 60_000
/** Between two resumes, so a dozen agents do not start their builds in the same second. */
export const RESTART_STAGGER_MS = 8_000
/** While the Mac is busy the next resume waits, at most this long each. */
export const RESTART_LOAD_WAIT_MS = 3 * 60_000

export interface RunningChat {
  chatId: string
  /** A permission prompt (or ask block) of its was open: the person's, not ours. */
  needsPerson?: boolean
  /** Stopped on purpose a moment before the snapshot. */
  stopped?: boolean
  /** Messages the person was told are taken up next, not begun yet. */
  promised?: string[]
}

export interface RunningSnapshot {
  /** When it was written (the quit, or the last heartbeat before a crash). */
  at: number
  /** Written by a clean quit (false: the last heartbeat, so the app crashed or was killed). */
  clean: boolean
  chats: RunningChat[]
}

/** What the app knows about one chat on start. */
export interface RestartFacts {
  exists: boolean
  /** A closed Conductor agent. */
  closed: boolean
  /** Already running again (a limit carry-on, a held spawn, the person). */
  generating: boolean
  /** A state set by hand (Later, Finished, Not finished): it holds until its next turn. */
  handMarked: boolean
  /** Keep-going switched off on its card. */
  keepOff: boolean
  /** "Keep going until done" is on: the nudges-off switch and the per-request cap do not hold it back. */
  persist?: boolean
  /** Its last message ends on an ask block the person has not answered. */
  asks: boolean
  /** Automatic resumes since the person last wrote to it (restarts and stalls). */
  resumes: number
}

export type RestartVerdict = { resume: true } | { resume: false; why: string }

export function restartVerdict(c: RunningChat, f: RestartFacts): RestartVerdict {
  if (!f.exists) return { resume: false, why: 'gone' }
  if (f.closed) return { resume: false, why: 'closed' }
  if (f.generating) return { resume: false, why: 'already working' }
  if (c.stopped) return { resume: false, why: 'stopped by the person' }
  if (c.needsPerson || f.asks) return { resume: false, why: 'waits on the person' }
  if (f.handMarked) return { resume: false, why: 'state set by hand' }
  if (f.keepOff && !f.persist) return { resume: false, why: 'keep-going is off' }
  if (f.resumes >= MAX_STALL_RESUMES && !f.persist)
    return { resume: false, why: `already resumed ${MAX_STALL_RESUMES} times for this request` }
  return { resume: true }
}

/** Which chats of a snapshot to resume, in its order, and why the others are left alone. */
export function pickRestartResumes(
  snap: RunningSnapshot | null,
  now: number,
  factsOf: (chatId: string) => RestartFacts
): { resume: string[]; skipped: { chatId: string; why: string }[] } {
  const out = { resume: [] as string[], skipped: [] as { chatId: string; why: string }[] }
  if (!snap) return out
  const old = now - snap.at > RESTART_WINDOW_MS
  const seen = new Set<string>()
  for (const c of snap.chats) {
    if (seen.has(c.chatId)) continue
    seen.add(c.chatId)
    if (old) {
      out.skipped.push({ chatId: c.chatId, why: 'too long ago' })
      continue
    }
    const v = restartVerdict(c, factsOf(c.chatId))
    if (v.resume) out.resume.push(c.chatId)
    else out.skipped.push({ chatId: c.chatId, why: v.why })
  }
  return out
}

/** Reads a stored snapshot (also the older `resumeAfterUpdate` note: {at, chatIds}). */
export function parseSnapshot(raw: string | undefined | null): RunningSnapshot | null {
  if (!raw) return null
  try {
    const v = JSON.parse(raw) as {
      at?: unknown
      clean?: unknown
      chats?: unknown
      chatIds?: unknown
    }
    if (typeof v.at !== 'number') return null
    if (Array.isArray(v.chats))
      return {
        at: v.at,
        clean: v.clean === true,
        chats: v.chats.filter(
          (c): c is RunningChat => !!c && typeof (c as RunningChat).chatId === 'string'
        )
      }
    if (Array.isArray(v.chatIds))
      return {
        at: v.at,
        clean: true,
        chats: v.chatIds
          .filter((c): c is string => typeof c === 'string')
          .map((chatId) => ({ chatId }))
      }
    return null
  } catch {
    return null
  }
}

const RESTART_WHY =
  'Superagent restarted while you were working, which stopped your current step and anything you had running (background tasks, servers, watchers)'

/**
 * What the agent is told. A Conductor agent gets the stall resume's words (same prefix, same
 * status-line rule); a plain chat a [Superagent] notice without the Conductor's rules.
 */
export function restartMessage(worker: boolean, promised: readonly string[] = []): string {
  const told = promised.length
    ? '\n\nThe person was told that these messages are taken up next, and you may never have read them. They are NOT done. ' +
      'Unless one is already done in this conversation or a later message replaced it, do them first, in this order:\n' +
      promised.map((t) => `- "${t.replace(/\s+/g, ' ').slice(0, 4000)}"`).join('\n')
    : ''
  return (worker
    ? `[Conductor] Continue from where you stopped: ${RESTART_WHY}. ` +
        `Check what is still done, restart what you need, pick up your last step and finish the task. Stop only for a decision, a permission or access only the person can give (ask it as an ask block), and end with your status line. ${NO_SELF_ANSWER}`
    : `[Superagent] Continue from where you stopped: ${RESTART_WHY}. ` +
        `Check what is still done, restart what you need, pick up your last step and finish the task. ${NO_SELF_ANSWER}`) + told
}

/** The words that mark a restart resume (system-notice.ts reads them). */
export const RESTART_MARK =
  /^\s*\[(?:Conductor|Superagent)\] Continue from where you stopped: Superagent restarted/
