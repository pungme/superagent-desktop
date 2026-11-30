import { keptLabel, type RefuseReason } from './conductor-cleanup'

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

/** What a flagged agent says on its row: "2 commits not on main" / "unsaved changes"… */
export function flagWords(reason: RefuseReason, unmerged?: number): string {
  if (reason === 'unmerged')
    return unmerged && unmerged > 0
      ? `${unmerged} commit${unmerged === 1 ? '' : 's'} not on main`
      : 'commits not on main'
  if (reason === 'dirty') return 'unsaved changes in its folder'
  if (reason === 'running') return 'still running'
  if (reason === 'unknown') return 'its folder could not be checked'
  if (reason === 'shared') return 'its folder is shared with another chat'
  if (reason === 'project-folder') return 'worked in your project folder (only the chat goes)'
  if (reason === 'outside-worktrees')
    return 'its folder is not a Superagent copy (only the chat goes)'
  if (reason === 'link') return 'its folder is a link (only the chat goes)'
  return keptLabel(reason)
}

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
}

export interface BulkPlan {
  items: BulkItem[]
  /** Numbers asked for that no agent of the project has. */
  missing: number[]
}

/** Which of the plan's agents go, given the person's ticks: `go` ones always, `tick` ones only when ticked, `refuse` never. */
export function willGo(plan: BulkPlan, ticked: ReadonlySet<string>): BulkItem[] {
  return plan.items.filter(
    (i) => i.outcome === 'go' || (i.outcome === 'tick' && ticked.has(i.chatId))
  )
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`

/** The confirmation's headline: "Delete 31 closed agents?" */
export function bulkTitle(count: number, filter: BulkFilter | null): string {
  if (filter?.kind === 'numbers') return `Delete ${plural(count, 'agent')}?`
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
}
