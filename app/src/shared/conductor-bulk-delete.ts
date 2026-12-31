import { keptLabel, type RefuseReason } from './conductor-cleanup'
import { FOLDER_STAYED, gitRefusedWords, listed } from './folder-stays'

/**
 * Deleting several agents at once (the Conductor's `conductor_delete_sessions` tool and the Closed
 * filter's "Delete all closed"): the rules, with no I/O. `main/conductor-cleanup-core.ts` reads the
 * facts, `main/conductor-bulk-delete.ts` asks the person once and acts.
 *
 * Three outcomes per agent, decided from what is true NOW:
 *  - `go`: nothing is lost (its work is merged or it never had a folder): deleted on the one yes.
 *  - `tick`: something may be lost (unmerged commits, unsaved files, a folder that is not a
 *    Superagent copy, or one that could not be checked). Not deleted unless the person ticks THAT agent
 *    in the confirmation.
 *  - `refuse`: it is running. Never deleted, tick or not.
 */

export type BulkFilter =
  | { kind: 'closed' }
  | { kind: 'closed-before'; before: number }
  | { kind: 'numbers'; tickets: number[] }
  /** Agents by chat id: the card's own Delete (one agent, ticket or not). */
  | { kind: 'chats'; ids: string[] }

export interface BulkRow {
  chatId: string
  ticket: number | null
  closedAt: number | null
  running: boolean
}

/** Which agents a filter names. Main and pinned chats are never rows; `exempt` (Keep) only counts for the bulk filters. */
export function selectRows<T extends BulkRow>(
  rows: T[],
  filter: BulkFilter,
  exempt: ReadonlySet<string> = new Set()
): { picked: T[]; missing: number[] } {
  if (filter.kind === 'chats') {
    const want = new Set(filter.ids)
    return { picked: rows.filter((r) => want.has(r.chatId)), missing: [] }
  }
  if (filter.kind === 'numbers') {
    const want = new Set(filter.tickets)
    const picked = rows.filter((r) => r.ticket != null && want.has(r.ticket))
    const have = new Set(picked.map((r) => r.ticket))
    return { picked, missing: [...want].filter((n) => !have.has(n)) }
  }
  const closed = rows.filter((r) => r.closedAt != null && !exempt.has(r.chatId))
  const picked =
    filter.kind === 'closed' ? closed : closed.filter((r) => (r.closedAt as number) < filter.before)
  return { picked, missing: [] }
}

export type Outcome = 'go' | 'tick' | 'refuse'

/** The folder rules' reasons that the person may overrule by ticking; `running` never. */
export function outcomeOf(v: { safe: true } | { safe: false; reason: RefuseReason }): Outcome {
  if (v.safe) return 'go'
  return v.reason === 'running' ? 'refuse' : 'tick'
}

/** "zz-check.spec.ts", "a.ts and b.ts", "a.ts, b.ts and 3 more": the files, by name. */
export function fileList(paths: readonly string[], show = 2): string {
  const names = paths.map((p) => p.replace(/\/+$/, '').split('/').pop() || p)
  if (names.length <= show + 1)
    return names.length > 1
      ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
      : (names[0] ?? '')
  return `${names.slice(0, show).join(', ')} and ${names.length - show} more`
}

/**
 * What a flagged agent says on its row: "2 commits not on main" / "unsaved: zz-check.spec.ts"…
 * `files` names what makes it so, when known (its folder's unsaved files, or the project files it
 * changed).
 */
export function flagWords(
  reason: RefuseReason,
  unmerged?: number,
  files?: readonly string[]
): string {
  if (reason === 'unmerged')
    return unmerged && unmerged > 0
      ? `${unmerged} commit${unmerged === 1 ? '' : 's'} not on main`
      : 'commits not on main'
  if (reason === 'dirty')
    return files?.length
      ? `unsaved in its folder: ${fileList(files)}`
      : 'unsaved changes in its folder'
  if (reason === 'edited-shared')
    return files?.length
      ? `changed ${fileList(files)} in your project folder (they stay)`
      : 'changed files in your project folder (they stay)'
  if (reason === 'running') return 'still running'
  if (reason === 'unknown') return 'its folder could not be checked'
  if (reason === 'shared') return 'its folder is shared with another chat (only the chat goes)'
  if (reason === 'project-folder') return 'worked in your project folder (only the chat goes)'
  if (reason === 'outside-worktrees')
    return 'its folder is not a Superagent copy (only the chat goes)'
  if (reason === 'link') return 'its folder is a link (only the chat goes)'
  return keptLabel(reason)
}

/** Why a folder is said to stay: another chat is in it, it could not be read, or it is not the agent's own. */
export type FolderStays = 'shared' | 'unknown' | 'other'

export interface BulkItem {
  chatId: string
  workspaceId: string
  ticket: number | null
  title: string
  closedAt: number | null
  outcome: Outcome
  /** Why it needs a tick or is refused. */
  reason?: RefuseReason
  /** The words for it. */
  flag?: string
  /** Its folder goes too (a copy of its own exists and may be removed). */
  hasFolder: boolean
  /** Its folder is said to stay: from then on only the chat goes, whatever changes before the delete. */
  folderStays?: FolderStays
  /** The files behind its flag, when known (relative to its folder, or to the project folder). */
  files?: string[]
}

/**
 * After a delete: folders that are still there though nobody said so before, or that git would not remove.
 * Undefined when there is nothing to say. `one`: a single agent was deleted.
 */
export function stayedNote(
  /** `gone`: repos of a copy that went before git refused the next. */
  stays: readonly { refused: boolean; gone?: readonly string[] }[],
  one: boolean
): string | undefined {
  if (!stays.length) return undefined
  const refused = stays.filter((s) => s.refused)
  const gone = [...new Set(refused.flatMap((s) => s.gone ?? []))]
  if (one) return refused.length ? gitRefusedWords(gone) : FOLDER_STAYED
  const whole = stays.length - refused.length
  const out: string[] = []
  if (whole)
    out.push(whole === 1 ? 'One folder stays, with everything in it.' : `${whole} folders stay, with everything in them.`)
  // Nothing about what is in these: git may have taken a part.
  if (refused.length) {
    const more = whole ? ' more' : ''
    out.push(
      refused.length === 1
        ? `One${more} folder stays: git would not remove it.`
        : `${refused.length}${more} folders stay: git would not remove them.`
    )
    if (gone.length) out.push(`The copy of ${listed(gone)} in ${refused.length === 1 ? 'it' : 'them'} is gone.`)
  }
  return out.join(' ')
}

/** For the line over a list of agents: which of their folders do not go. */
export function foldersThatStay(items: readonly BulkItem[]): string {
  const what = [
    ...(items.some((i) => i.folderStays === 'shared' || i.reason === 'shared') ? ['a folder another chat works in'] : []),
    ...(items.some((i) => i.folderStays === 'unknown' || (i.reason === 'unknown' && !i.hasFolder))
      ? ['one the Mac could not check']
      : [])
  ]
  return what.length ? `, except ${what.join(' and ')}` : ''
}

export interface BulkPlan {
  items: BulkItem[]
  /** Numbers asked for that no agent of the project has. */
  missing: number[]
  /**
   * The project's own checkout has uncommitted edits that no agent being deleted made. Deleting
   * never touches that folder; the card says so once, calmly, and can list them.
   */
  projectEdits?: ProjectEdits
}

/** Uncommitted edits in the project's own folder (its checkout, or each repo of a folder of repos). */
export interface ProjectEdits {
  /** Paths relative to the project folder ("superagent-desktop/app/src/…/Sidebar.tsx"). */
  files: string[]
  /** Every one of them is older than the oldest agent in the plan. */
  beforeAgents: boolean
}

/** "The main folder has 9 uncommitted edits from before these agents; they stay." */
export function projectEditsLine(e: ProjectEdits, agents: number): string {
  const n = e.files.length
  const what = `${n} uncommitted edit${n === 1 ? '' : 's'}`
  const when = e.beforeAgents ? ` from before ${agents === 1 ? 'this agent' : 'these agents'}` : ''
  return `The main folder has ${what}${when}; ${n === 1 ? 'it stays' : 'they stay'}.`
}

/** A file in a shared folder: where, and when it last changed (null: it is gone, i.e. deleted). */
export interface DirtyFile {
  path: string
  mtime: number | null
}

/** The shared folder's uncommitted files when an agent started there (`sharedSnap:<chatId>` in kv). */
export interface SharedSnapshot {
  at: number
  /** Absolute path → mtime then (null: deleted then). */
  files: Record<string, number | null>
}

/** What an agent's own transcript says it edited (Edit / Write / MultiEdit / NotebookEdit). */
export interface EditedPaths {
  /** Absolute paths, from Claude Code's own session log. */
  full: string[]
  /** File names only, from Superagent's record (`diff` events, the tool's short detail). */
  names: string[]
}

/**
 * Which of a shared folder's uncommitted files THIS agent changed: an agent that ran in the
 * project's own checkout (it had no folder of its own) owns none of the edits that were there
 * before it, or that somebody else made.
 *
 * - With a snapshot from its start: the files that are new or changed since then, and changed while
 *   it was around (`window`).
 * - Without one (every agent from before the snapshot existed): only files its transcript shows it
 *   editing. A full path must match; a bare file name only counts when the file changed while it
 *   was around. No transcript at all: none are its.
 */
export function sharedEditsOf(i: {
  dirty: readonly DirtyFile[]
  snapshot: SharedSnapshot | null
  edited: EditedPaths | null
  window: { from: number; to: number }
}): string[] {
  const during = (f: DirtyFile): boolean =>
    f.mtime == null || (f.mtime >= i.window.from - 1000 && f.mtime <= i.window.to + 60_000)
  if (i.snapshot) {
    const snap = i.snapshot
    return i.dirty
      .filter((f) => {
        if (!(f.path in snap.files)) return during(f)
        const before = snap.files[f.path]
        return before !== f.mtime && during(f)
      })
      .map((f) => f.path)
  }
  if (!i.edited) return []
  const full = new Set(i.edited.full.map((p) => p.replace(/\/+$/, '')))
  const names = new Set(i.edited.names)
  const base = (p: string): string => p.replace(/\/+$/, '').split('/').pop() ?? p
  return i.dirty
    .filter((f) => {
      const p = f.path.replace(/\/+$/, '')
      if (full.has(p) || [...full].some((x) => x.startsWith(p + '/'))) return true
      return names.has(base(p)) && during(f)
    })
    .map((f) => f.path)
}

/** Which of the plan's agents go, given the person's ticks: `go` ones always, `tick` ones only when ticked, `refuse` never. */
export function willGo(plan: BulkPlan, ticked: ReadonlySet<string>): BulkItem[] {
  return plan.items.filter(
    (i) => i.outcome === 'go' || (i.outcome === 'tick' && ticked.has(i.chatId))
  )
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`

/** The confirmation's headline: "Delete 31 closed agents?" */
export function bulkTitle(count: number, filter: Pick<BulkFilter, 'kind'> | null): string {
  if (filter?.kind === 'numbers' || filter?.kind === 'chats')
    return `Delete ${plural(count, 'agent')}?`
  return `Delete ${plural(count, 'closed agent')}?`
}

/** What Main is told after a run, in one line. */
export function bulkResultLine(r: {
  removed: number
  kept: { title: string; reason: RefuseReason }[]
  undone?: boolean
}): string {
  if (r.undone) return 'The person undid it: nothing was deleted.'
  const head = r.removed ? `Deleted ${plural(r.removed, 'agent')}.` : 'Deleted nothing.'
  if (!r.kept.length) return head
  const why = r.kept
    .slice(0, 5)
    .map((k) => `${k.title || 'Untitled'} (${flagWords(k.reason)})`)
    .join('; ')
  return `${head} Kept ${r.kept.length}: ${why}${r.kept.length > 5 ? '…' : ''}.`
}

/** A date from the tool ("2026-11-01", ISO, or "30 days") as ms; null when it is none of those. */
export function parseBefore(raw: string, now: number): number | null {
  const s = raw.trim()
  const days = /^(\d{1,4})\s*(?:d|days?)(?:\s+ago)?$/i.exec(s)
  if (days) return now - Number(days[1]) * 86_400_000
  if (!/^\d{4}-\d{2}-\d{2}/.test(s)) return null
  const t = Date.parse(s)
  return Number.isFinite(t) ? t : null
}

/** What a window is asked to confirm. */
export interface BulkAsk {
  requestId: string
  workspaceId: string
  filter: BulkFilter
  plan: BulkPlan
  /** The Conductor asked for it (its tool), not the person's own click. */
  by?: 'agent'
}

/** A confirmation is over, wherever it was answered: every other copy of it closes. */
export interface BulkSettled {
  type: 'settled'
  requestId: string
  workspaceId: string
  /** `expired`: nobody answered in time, so nothing was deleted. */
  how: 'confirmed' | 'cancelled' | 'expired'
}
