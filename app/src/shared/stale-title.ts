/**
 * Agent titles that no longer fit (2026-12-11, the person with a screenshot of two hand renames:
 * "conductor should also change the agent name from time to time where it make sense"; "i mean put
 * this in the conductor behavior!!!"). #380 kept "Desktop beta 2.1.5-beta.2 release" while it shipped
 * stable 2.1.6; #377 kept "Seamless Windows first run" while it worked on Claude setup.
 *
 * agent-title.ts renames PLACEHOLDERS once. This is the other half: a title that was good and went
 * stale. A check in the Conductor loop (the state block lists what it finds on every message,
 * always whole, until the agent is renamed) rather than a prompt line Main has to remember.
 *
 * 2026-12-19: judged against the agent's TASK (its brief and later briefs that carry a job), never
 * its current activity line. Comparing with the activity made the Conductor rename agents after
 * whatever they were doing ("Nine-agent check sweep") and flag the same agent again after each
 * rename. A rename by the Conductor records the task it answered (`TITLE_ACK_KEY`): no new flag
 * until the task changes.
 * Pure; the wiring is `staleTitlesOf` in main/conductor-tools.ts.
 */
import { contentWords } from './boss-gate'
import { placeholderReason } from './agent-title'

/** kv prefixes (main-owned under 'agentTitle.'): an agent's later briefs, and the task a rename answered. */
export const TASK_FOLLOWUPS_KEY = 'agentTitle.followUps:'
export const TITLE_ACK_KEY = 'agentTitle.ack:'

export interface TitleFacts {
  /** "#380" or "WD-299 (#142)": how Main names it. */
  name: string
  title: string
  /**
   * The TASK: its brief (the first message, the person's ask). Never what the agent is doing now:
   * that is the line under the title (2026-12-19, the person: "The title of the agent should
   * represent the task, not what its doing. What its doing is the text below the title").
   */
  task: string
  /** Later messages sent to it that carry a job (oldest first): a follow-up can change the task. */
  followUps?: string[]
  /** The person named it by hand: never touched. */
  byPerson?: boolean
  /** The Conductor (or Superagent) gave the current title. */
  byConductor?: boolean
  /** `taskKey` of the task when its title was last set by the Conductor: no flag until the task changes. */
  ackedTask?: string | null
  /** Open (not closed). */
  open: boolean
}

export interface StaleTitle {
  name: string
  title: string
  why: string
}

/** A follow-up counts as part of the task only when it says enough to be a job ("continue" is not). */
const MIN_FOLLOWUP_WORDS = 8

export function jobFollowUps(followUps: string[] | undefined): string[] {
  return (followUps ?? []).filter((t) => contentWords(t ?? '').length >= MIN_FOLLOWUP_WORDS)
}

/** A short fingerprint of the task (brief + job follow-ups): changes only when the job does. */
export function taskKey(task: string, followUps?: string[]): string {
  const text = [task, ...jobFollowUps(followUps)].join('\u0001')
  let h = 5381
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0
  return `${jobFollowUps(followUps).length}:${(h >>> 0).toString(36)}`
}

const VERSION = /\b\d+\.\d+(?:\.\d+)?(?:-(?:beta|rc|alpha)\.\d+)?\b/g
const KIND = /\b(beta|stable|rc|alpha|testflight)\b/gi

const norm = (v: string): string => v.toLowerCase()

/** Versions and release kinds in a text, newest-first order kept by position (later = newer). */
function releaseWords(t: string): { versions: string[]; kinds: string[] } {
  return {
    versions: [...t.matchAll(VERSION)].map((m) => norm(m[0])),
    kinds: [...t.matchAll(KIND)].map((m) => norm(m[1]))
  }
}

const MIN_TASK_WORDS = 6

/**
 * Whether one agent's title no longer names its task, and why in a short sentence; null when it
 * fits. Judged against the task (brief + follow-ups that carry a job), never its activity.
 */
export function staleTitleOf(f: TitleFacts): StaleTitle | null {
  if (!f.open || f.byPerson) return null
  const follow = jobFollowUps(f.followUps)
  const taskText = [f.task, ...follow].filter(Boolean).join(' ')
  if (contentWords(taskText).length < MIN_TASK_WORDS) return null
  // Renamed for this task already: quiet until the task itself changes.
  if (f.ackedTask && f.ackedTask === taskKey(f.task, f.followUps)) return null
  const base = { name: f.name, title: f.title }

  // 1. Vague, generic or the raw first message.
  const vague = placeholderReason(f.title, { byConductor: f.byConductor, firstMessage: f.task })
  if (vague) return { ...base, why: `the title is ${vague}, not the task` }

  // 2. A release title whose version or kind a later brief moved past ("beta 2.1.5-beta.2" -> stable 2.1.6).
  const t = releaseWords(f.title)
  if (follow.length && (t.versions.length || t.kinds.length)) {
    const r = releaseWords(follow.join(' '))
    const all = releaseWords(taskText)
    const newest = r.versions[r.versions.length - 1]
    const titleHas = (v: string): boolean => t.versions.includes(v)
    const lastKind = r.kinds[r.kinds.length - 1]
    if (newest && t.versions.length && !titleHas(newest) && all.versions.filter(titleHas).length <= 1)
      return { ...base, why: `its task is ${newest} now, the title says ${t.versions[0]}` }
    if (t.kinds.length && lastKind && !t.kinds.includes(lastKind) && !r.kinds.some((k) => t.kinds.includes(k)))
      return { ...base, why: `the title says ${t.kinds[0]}, its task is ${lastKind} now` }
  }

  // 3. The title's words are nowhere in its task (a follow-up gave it another job, or the title missed it).
  const tw = contentWords(f.title)
  if (tw.length >= 2) {
    const words = contentWords(taskText)
    const stem = (w: string): string => w.slice(0, Math.max(4, w.length - 2))
    const have = new Set(words)
    const stems = new Set(words.map(stem))
    const hit = tw.filter((w) => have.has(w) || stems.has(stem(w))).length
    if (hit === 0) return { ...base, why: "none of the title's words appear in its task" }
  }
  return null
}

/** The lines for the state block: one per stale title, with what to do. Empty when all fit. */
export function staleTitleLines(items: TitleFacts[]): string[] {
  const out: string[] = []
  for (const f of items) {
    const s = staleTitleOf(f)
    if (s) out.push(`${s.name} "${s.title}": ${s.why}`)
  }
  return out.slice(0, 8)
}

export const STALE_TITLES_HEADER =
  'STALE TITLES (the title of these agents does not name their task; a title names the TASK the agent was given, the line under it says what it is doing, so never rename for its current activity. Rename each now with conductor_rename_session, a 3 to 6 word noun phrase for the task, then say in one line "Renamed #N: old -> new". Do it in this turn, before anything else you were going to say):'
