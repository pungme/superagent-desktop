/**
 * What an agent has running in the background, by name: the opened chat's "Running in background"
 * strip in a mini form on the agent's card (desktop and phone).
 *
 * Main keeps the live tasks of every agent from the CLI's own events (`companion/reaper.ts`:
 * `task_started`, `background_tasks_changed`, `task_notification`), whether a window shows the
 * chat or not, and publishes them as `ConductorSession.running`. Pure: no Electron, no DOM.
 */

export interface RunningItem {
  /** The CLI's task id (stable while it runs). */
  id: string
  /** A sub-agent (Agent/Task tool) or a background task (run_in_background Bash, Monitor). */
  kind: 'agent' | 'task'
  /** What it is, in the words the opened strip uses: its description. */
  label: string
  /** When it was first seen (ms). */
  startedAt: number
  /** The Bash/Monitor/Agent call that started it: the opened strip keys its pills on this. */
  toolUseId?: string
}

/** A live task as the reaper keeps it. */
export interface TrackedLive {
  kind?: string
  tool?: string
  description?: string
  /** The Bash / Monitor command, when the reaper saw the call (shared/bg-poll.ts). */
  command?: string
  startedAt?: number
}

/** The CLI's task_type for a sub-agent. */
export const SUBAGENT_TYPE = 'local_agent'

/** Longest label carried to a window or phone; the chip truncates further, the tooltip shows it. */
const LABEL_MAX = 160

/** One live task as a card shows it. */
export function runningItem(id: string, t: TrackedLive, now: number): RunningItem {
  const kind = t.kind === SUBAGENT_TYPE ? 'agent' : 'task'
  const words = (t.description ?? '').replace(/\s+/g, ' ').trim()
  return {
    id,
    kind,
    label: (words || (kind === 'agent' ? 'Sub-agent' : 'Background task')).slice(0, LABEL_MAX),
    startedAt: t.startedAt ?? now,
    ...(t.tool ? { toolUseId: t.tool } : {})
  }
}

/** Sub-agents first (they are the work), then tasks; oldest first inside each, so chips hold still. */
export function orderRunning(items: RunningItem[]): RunningItem[] {
  return [...items].sort(
    (a, b) =>
      (a.kind === b.kind ? 0 : a.kind === 'agent' ? -1 : 1) ||
      a.startedAt - b.startedAt ||
      a.id.localeCompare(b.id)
  )
}

/**
 * The names a mounted chat reports (`busy[chatId].what`) as items, for an agent main has no list
 * for (a Codex chat, a `… &` job the CLI never registered). No times: they are not known.
 */
export function fromWhat(what: string[] | undefined): RunningItem[] {
  return (what ?? [])
    .map((w) => w.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .map((label, i) => ({ id: `what-${i}`, kind: 'task' as const, label, startedAt: 0 }))
}

/**
 * How many run, from the state's reason ("2 background tasks running", "1 sub-agent running"),
 * for a card whose pill is the progress meter and so no longer says it (agent-cards.css
 * `.cr-meter`). 0 when the reason says nothing of the kind.
 */
export function countFromWhy(why: string | undefined): number {
  const m = /\b(\d+) (?:sub-agents?|background tasks?) running\b/i.exec(why ?? '')
  return m ? Number(m[1]) : 0
}

/** How many chips a card shows before "+N": three, or two when that leaves only one hidden. */
export const MINI_MAX = 3

/** The chips to show and how many are behind "+N". Showing 2 of 3 and "+1" is silly: show all 3. */
export function miniFit(
  items: RunningItem[],
  max = MINI_MAX
): { shown: RunningItem[]; more: number } {
  if (items.length <= max) return { shown: items, more: 0 }
  const keep = Math.max(1, max - 1)
  return { shown: items.slice(0, keep), more: items.length - keep }
}

/** A task's age the way the opened strip says it: "40s", "4m", "2h". Empty when unknown. */
export function runAge(startedAt: number, now: number): string {
  if (!startedAt || !now) return ''
  const s = Math.max(0, Math.round((now - startedAt) / 1000))
  if (s < 60) return `${Math.max(1, s)}s`
  const m = Math.round(s / 60)
  if (m < 60) return `${m}m`
  return `${Math.round(m / 60)}h`
}

/** A chip's tooltip: its whole name, what it is, and for how long. */
export function runTitle(it: RunningItem, now: number): string {
  const age = runAge(it.startedAt, now)
  return `${it.kind === 'agent' ? 'Sub-agent' : 'Background task'}: ${it.label}${age ? ` · ${age}` : ''}`
}

/** The tiny count on a one-line row: "3", with a tooltip of the names. */
export function runCountTitle(items: RunningItem[]): string {
  const agents = items.filter((i) => i.kind === 'agent').length
  const tasks = items.length - agents
  const head = [
    agents ? `${agents} sub-agent${agents === 1 ? '' : 's'}` : '',
    tasks ? `${tasks} background task${tasks === 1 ? '' : 's'}` : ''
  ]
    .filter(Boolean)
    .join(' and ')
  return `${head} running:\n${items.map((i) => `• ${i.label}`).join('\n')}`
}
