/**
 * An agent's estimated progress ("56% done") for the Conductor's cards, the opened agent, the fleet
 * strip, the sidebar and the phone. Pure: main feeds it the agent's events as they happen (no
 * polling) and reads an estimate when it builds the session list.
 *
 * Honest first. In order of trust:
 *  1. its own task list (TodoWrite, or TaskCreate / TaskUpdate): completed / total, an in-progress
 *     task counting half;
 *  2. its own one-line report, "Progress: 3/5 steps" or "Progress: 60%" (the worker brief and the
 *     Conductor's nudges ask for it when it keeps no task list);
 *  3. only when neither exists: the phases seen (reading → editing → testing → pushing) and the
 *     time since it started against how long this project's agents usually take. Shown with "~",
 *     and never near 100.
 *     A guess is only shown while the agent works (or needs you, recently): a stopped (Waiting,
 *     Idle) or long-quiet one shows none.
 * Nothing seen at all → no number, rather than a made-up one. Done = 100. The shown number moves
 * smoothly: it never falls back wildly (a longer task list may pull it back a little at a time).
 */

import type { SessionGroupKey } from './conductor'

export type ProgressSource = 'tasks' | 'plan' | 'phase'

/** What the surfaces show. Absent (undefined) when there is no honest number. */
export interface AgentProgress {
  /** 0–100, whole numbers. */
  pct: number
  /** Low confidence (phases / time): show "~56%". */
  approx?: boolean
  source: ProgressSource
  /** In words for a tooltip: "3 of 5 tasks", "its own estimate", "testing (guessed)". */
  detail?: string
  /** It waits on the person: show the number plus "needs you". */
  needsYou?: boolean
  /** From a task list: how many are done of how many ("3 of 7 done"). */
  done?: number
  total?: number
  /** The list itself when the agent keeps a whole one (agent_todos / TodoWrite), for the card and the phone. */
  items?: { text: string; status: string }[]
}

export type Phase = 0 | 1 | 2 | 3 | 4
export const PHASE_NAMES = ['', 'reading', 'editing', 'testing', 'pushing'] as const
/** Where a phase puts a run that has nothing better: low on purpose. */
const PHASE_PCT = [0, 12, 35, 60, 80]
/** A guess never claims more than this. */
const GUESS_CAP = 85
/** A turn that ended longer ago than this no longer gets a guessed number. */
const STALE_GUESS_MS = 6 * 3600_000
/** A real list may pull the shown number back, but at most this much per change. */
const MAX_DROP = 8

export interface ProgressTrack {
  /** The latest TodoWrite list. */
  todos: { text: string; status: string }[] | null
  /** TaskCreate / TaskUpdate tasks by id (Claude numbers them 1, 2, 3… per session). */
  tasks: Record<string, string>
  created: number
  /** Task-list calls waiting for their result, by tool id: a call that failed changed nothing. */
  waiting: Record<string, NonNullable<ProgressEvent['task']>>
  /** Its own last report. */
  plan: { done: number; total: number } | { pct: number } | null
  phase: Phase
  /** When this run began (ms), when known. */
  startedAt: number | null
  /** Its turn ended; a new message from the person (or Main) starts a new run. */
  ended: boolean
  endedAt: number | null
  /** The number last shown, for smoothing. */
  shown: number | null
}

export const freshTrack = (): ProgressTrack => ({
  todos: null,
  tasks: {},
  created: 0,
  waiting: {},
  plan: null,
  phase: 0,
  startedAt: null,
  ended: false,
  endedAt: null,
  shown: null
})

/** The parts of an agent event this reads (the WireEventData shapes, loosely). */
export interface ProgressEvent {
  kind: string
  /** A tool call's id; a tool_result names it as toolId. */
  id?: string
  toolId?: string
  ok?: boolean
  summary?: string
  text?: string
  name?: string
  detail?: string
  file?: string
  source?: string
  task?: {
    todos?: { text: string; status: string }[]
    subject?: string
    taskId?: string
    status?: string
  }
}

/**
 * "Progress: 3/5", "Progress: 3 of 5 steps", "Progress: 60%", "**Progress:** ~40 %". The last one
 * in the text wins. Absurd numbers are ignored.
 */
export function parseSelfReport(text: string): ProgressTrack['plan'] {
  const re =
    /(?:^|\n)[\s>*_`-]*progress[*_`]*\s*[:=–—-]\s*[*_`]*\s*~?\s*(?:(\d{1,3})\s*(?:\/|of)\s*(\d{1,3})|(\d{1,3})\s*%)/gi
  let found: ProgressTrack['plan'] = null
  for (const m of text.matchAll(re)) {
    if (m[1] != null && m[2] != null) {
      const done = Number(m[1])
      const total = Number(m[2])
      if (total > 0 && total <= 200 && done <= total) found = { done, total }
    } else if (m[3] != null) {
      const pct = Number(m[3])
      if (pct >= 0 && pct <= 100) found = { pct }
    }
  }
  return found
}

const TEST_RE =
  /\b(vitest|jest|pytest|playwright|mocha|typecheck|tsc\b|npm (?:run )?test|yarn test|pnpm test|go test|cargo test|xcodebuild test|swift test|lint)\b/i
const PUSH_RE = /\bgit\s+push\b|\bgh\s+pr\s+(?:create|merge)\b|\bglab\s+mr\s+create\b/i
const EDIT_TOOLS = /^(Edit|Write|MultiEdit|NotebookEdit|apply_patch|write_file|edit_file|replace)$/i

/** The phase a tool call shows: any look is reading, a change is editing, tests, then pushing. */
export function phaseOf(e: ProgressEvent): Phase {
  if (e.kind === 'diff' || e.kind === 'file') return 2
  if (e.kind !== 'tool') return 0
  const name = e.name ?? ''
  const detail = e.detail ?? ''
  // Planning is not progress on the work itself.
  if (/^(TodoWrite|Task(Create|Update|List|Get))$/.test(name)) return 0
  if (EDIT_TOOLS.test(name)) return 2
  if (PUSH_RE.test(detail)) return 4
  if (TEST_RE.test(detail)) return 3
  return 1
}

/** Take one event. Returns whether anything that matters to the estimate changed. */
export function feedProgress(t: ProgressTrack, e: ProgressEvent, now: number): boolean {
  if (e.kind === 'user') {
    // A notice from Superagent (a "[Conductor] continue" nudge) carries the same run on.
    if (e.source === 'superagent') {
      if (t.ended) t.ended = false
      return false
    }
    if (t.ended) {
      // New work after a finished turn: a new run, measured from here.
      const next = freshTrack()
      Object.assign(t, next, { startedAt: now })
      return true
    }
    if (t.startedAt == null) t.startedAt = now
    return false
  }
  if (e.kind === 'turn_end') {
    t.ended = true
    t.endedAt = now
    return true
  }
  if (t.startedAt == null && (e.kind === 'tool' || e.kind === 'assistant' || e.kind === 'diff'))
    t.startedAt = now
  if (t.ended && (e.kind === 'tool' || e.kind === 'assistant' || e.kind === 'diff')) t.ended = false
  let changed = false
  if (e.kind === 'assistant' && e.text) {
    const plan = parseSelfReport(e.text)
    if (plan) {
      t.plan = plan
      changed = true
    }
  }
  if (e.kind === 'tool_result' && e.toolId && t.waiting[e.toolId]) {
    const task = t.waiting[e.toolId]
    delete t.waiting[e.toolId]
    if (e.ok !== false) changed = applyTask(t, task, e.summary) || changed
  } else if (e.kind === 'tool' && e.task) {
    // Counted once it worked ("TaskCreate is disabled" and the like leave the list as it was).
    if (e.id) t.waiting[e.id] = e.task
    else changed = applyTask(t, e.task) || changed
  }
  const p = phaseOf(e)
  if (p > t.phase) {
    t.phase = p
    changed = true
  }
  return changed
}

/** A task-list call that went through. `result` is its tool's answer ("Task #3 created…"). */
function applyTask(
  t: ProgressTrack,
  task: NonNullable<ProgressEvent['task']>,
  result?: string
): boolean {
  if (task.todos) {
    t.todos = task.todos.map((x) => ({ text: x.text, status: x.status }))
    return true
  }
  if (task.subject && !task.taskId) {
    const id = result?.match(/\btask\s*#?(\d+)/i)?.[1]
    t.created = id ? Math.max(t.created, Number(id)) : t.created + 1
    t.tasks[id ?? String(t.created)] = 'pending'
    return true
  }
  if (task.taskId && task.status) {
    if (task.status === 'deleted') delete t.tasks[task.taskId]
    else t.tasks[task.taskId] = task.status
    return true
  }
  return false
}

/** completed / total, an in-progress item counting half. */
function fromList(statuses: string[]): { pct: number; done: number; total: number } | null {
  const total = statuses.length
  if (!total) return null
  const done = statuses.filter((s) => s === 'completed').length
  const doing = statuses.filter((s) => s === 'in_progress').length
  return { pct: ((done + doing * 0.5) / total) * 100, done, total }
}

export interface EstimateContext {
  group: SessionGroupKey
  now: number
  /** How long this project's agents usually take to finish (median, ms), when known. */
  typicalMs?: number
}

/** The raw estimate before smoothing; null when there is nothing honest to say. */
export function rawEstimate(t: ProgressTrack, ctx: EstimateContext): AgentProgress | null {
  if (ctx.group === 'closed') return null
  const needsYou = ctx.group === 'needs-you' ? true : undefined
  if (ctx.group === 'done') return { pct: 100, source: sourceOf(t), detail: 'done' }
  const list = t.todos?.length
    ? fromList(t.todos.map((x) => x.status))
    : fromList(Object.values(t.tasks))
  if (list) {
    // All ticked but still at it (checking, pushing): close, not done.
    const pct = list.done === list.total ? 95 : Math.min(95, list.pct)
    return {
      pct: Math.round(pct),
      source: 'tasks',
      detail: `${list.done} of ${list.total} ${list.total === 1 ? 'task' : 'tasks'}`,
      needsYou,
      done: list.done,
      total: list.total,
      ...(t.todos?.length ? { items: t.todos.slice(0, 40).map((x) => ({ text: x.text, status: x.status })) } : {})
    }
  }
  if (t.plan) {
    const pct = 'pct' in t.plan ? t.plan.pct : t.plan.total ? (t.plan.done / t.plan.total) * 100 : 0
    return {
      pct: Math.round(Math.min(95, pct)),
      source: 'plan',
      detail:
        'pct' in t.plan
          ? 'its own estimate'
          : `${t.plan.done} of ${t.plan.total} steps (its own report)`,
      needsYou
    }
  }
  if (t.phase === 0) return null
  // A guess from phases and time alone says nothing once the agent has stopped (Waiting, Idle, or
  // asking you) or sat for hours: every such agent read "~12%", a 61-day-old one too, and finished
  // agents showed "~12% · needs you". No number is more honest.
  if (ctx.group === 'waiting' || ctx.group === 'idle' || ctx.group === 'needs-you') return null
  if (t.ended && t.endedAt != null && ctx.now - t.endedAt > STALE_GUESS_MS) return null
  let pct = PHASE_PCT[t.phase]
  if (ctx.typicalMs && ctx.typicalMs > 0 && t.startedAt != null) {
    const end = t.ended && t.endedAt ? t.endedAt : ctx.now
    const byTime = (Math.max(0, end - t.startedAt) / ctx.typicalMs) * 75
    // Time alone can lift a phase a little, never past the next phase's mark.
    pct = Math.max(pct, Math.min(byTime, (PHASE_PCT[t.phase + 1] ?? GUESS_CAP) - 2))
  }
  return {
    pct: Math.round(Math.min(GUESS_CAP, pct)),
    approx: true,
    source: 'phase',
    detail: `${PHASE_NAMES[t.phase]} (a guess)`,
    needsYou
  }
}

function sourceOf(t: ProgressTrack): ProgressSource {
  if (t.todos?.length || Object.keys(t.tasks).length) return 'tasks'
  return t.plan ? 'plan' : 'phase'
}

/**
 * The number to show, from the last one shown: Done jumps to 100; otherwise a real list (tasks or
 * its own report) may pull it back at most MAX_DROP per change, and a guess never goes back.
 */
export function smoothProgress(shown: number | null, next: AgentProgress): AgentProgress {
  // Done was 100; anything after it is new work and starts from its own number.
  const prev = shown != null && shown >= 100 ? null : shown
  if (prev == null || next.pct >= prev || next.detail === 'done') return next
  if (next.source === 'phase') return { ...next, pct: prev }
  return { ...next, pct: Math.max(next.pct, prev - MAX_DROP) }
}

/** Estimate and remember what was shown, so the next estimate moves smoothly from it. */
export function estimateProgress(
  t: ProgressTrack,
  ctx: EstimateContext
): AgentProgress | undefined {
  const raw = rawEstimate(t, ctx)
  if (!raw) return undefined
  const out = smoothProgress(t.shown, raw)
  t.shown = out.pct
  return out
}

/** "56%", "~56%". */
export function progressLabel(p: AgentProgress): string {
  return `${p.approx ? '~' : ''}${p.pct}%`
}

/** "Estimated from its task list: 3 of 5 tasks." */
export function progressTitle(p: AgentProgress): string {
  if (p.detail === 'done') return 'Done'
  const why =
    p.source === 'tasks'
      ? `estimated from its task list (${p.detail})`
      : p.source === 'plan'
        ? `estimated from its own report (${p.detail})`
        : `a rough guess: it is ${p.detail?.replace(/ \(a guess\)$/, '') ?? 'at work'}, and has no task list`
  return `${progressWords(p)}: ${why}`
}

/** "56% done", "~30% done · needs you", "Done". */
export function progressWords(p: AgentProgress): string {
  if (p.detail === 'done') return 'Done'
  return `${progressLabel(p)} done${p.needsYou ? ' · needs you' : ''}`
}

/** The median of the last finished runs' lengths (ms); undefined with fewer than three. */
export function typicalRun(durations: number[]): number | undefined {
  const d = durations.filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b)
  if (d.length < 3) return undefined
  const mid = Math.floor(d.length / 2)
  return d.length % 2 ? d[mid] : (d[mid - 1] + d[mid]) / 2
}

/** The line in every worker's brief that asks for something to read progress from. */
export const PROGRESS_BRIEF =
  'Progress: keep a task list (TodoWrite, or TaskCreate/TaskUpdate) for work of more than one step and mark each step done as you go; the Conductor shows it as your progress. If you keep no list, end each reply with one line "Progress: <done>/<total> steps".'

/** Added to the Conductor's nudges when the agent has given nothing to read progress from. */
export const PROGRESS_ASK =
  'You have no to-do list on your card: call agent_todos now with the steps you plan and keep it current (without that tool, end your reply with one line "Progress: <done>/<total> steps").'

/** One live agent's number on the overview (the sidebar hover, the phone). */
export interface ProgressLine {
  title: string
  ticket: number | null
  pct: number
  approx?: boolean
  needsYou?: boolean
}

/**
 * The sidebar row's hover, after the counts: one line per agent with a number, most done first,
 * at most eight. "" when none has one.
 */
export function progressHover(lines: ProgressLine[] | undefined, max = 8): string {
  if (!lines?.length) return ''
  const sorted = [...lines].sort((a, b) => b.pct - a.pct)
  const shown = sorted.slice(0, max).map((l) => {
    const name = l.title.trim() || 'Untitled'
    return `${name}: ${l.approx ? '~' : ''}${l.pct}%${l.pct >= 100 ? ' (done)' : ''}${l.needsYou ? ' · needs you' : ''}`
  })
  if (sorted.length > max) shown.push(`+${sorted.length - max} more`)
  return `\n${shown.join('\n')}`
}
