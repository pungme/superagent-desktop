/**
 * "Sort these out for me" in the delete dialog: the rules and the words, with no I/O
 * (`main/conductor-triage-core.ts` reads the machine and saves what must be saved).
 *
 * The person cannot judge "commits not on main" or "unsaved .env", and should not have to. So
 * every flagged agent is settled by the app:
 *  - `clear`: nothing is lost (its work is already on main, its config files are already in the
 *    project, or it has only the chat to remove) or everything that would be lost was saved first.
 *    Goes on the one Delete button, silently.
 *  - `ask`: real work that never reached main. It was saved first (a branch / a folder), so Delete
 *    is always safe; the only question left is "do you still want this agent?".
 *  - `keep`: it is working right now. Never deleted, said in one plain line. Anything else goes
 *    when the person says Delete (2026-12-15): what could not be saved is said, never a reason to stay.
 */

import type { FolderStays } from './conductor-bulk-delete'

export type TriageVerdict = 'clear' | 'ask' | 'keep'

export interface TriageItem {
  chatId: string
  verdict: TriageVerdict
  /** One plain sentence for the person: no commit, branch, or file-type words. */
  words: string
  /** The raw facts behind a small "Details" toggle (subjects, file names, where it was saved). */
  details: string[]
  /** For `ask`: the answer to offer first. */
  recommend?: 'delete' | 'keep'
  /** Its folder is said to stay: only the chat goes (BulkItem.folderStays). */
  folderStays?: FolderStays
}

export type TriageEvent =
  | { type: 'progress'; requestId: string; done: number; total: number }
  | { type: 'done'; requestId: string; items: TriageItem[]; failed?: boolean }

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`

/** "Checking 12 of 37…" */
export function checkingLine(done: number, total: number): string {
  return `Checking ${Math.min(done + 1, total)} of ${total}…`
}

/** What the person reads once it is sorted: "Cleared 31 agents. 6 need a quick yes/no." */
export function triageHeadline(c: { cleared: number; asks: number; kept: number }): string {
  const head = c.cleared ? `Cleared ${plural(c.cleared, 'agent')}.` : 'Nothing was safe to clear.'
  const rest: string[] = []
  if (c.asks) rest.push(`${c.asks} ${c.asks === 1 ? 'needs' : 'need'} a quick yes/no`)
  if (c.kept) rest.push(`${c.kept} stay${c.kept === 1 ? 's' : ''} for now`)
  return rest.length ? `${head} ${rest.join('; ')}.` : head
}

/** What was found for one agent, as numbers the sentence is made from. */
export interface WorkFound {
  /** Files it changed that never reached main (commits and uncommitted work together). */
  files: number
  /** Whole sets of changes ("commits") that never reached main. */
  changes: number
}

/** "It changed 3 files that never reached your main code. Saved on the branch rescue/… first." */
export function askWords(w: WorkFound, where = ''): string {
  const what = w.files > 0 ? plural(w.files, 'file') : plural(Math.max(w.changes, 1), 'change')
  return `It made ${what} that never reached your main code. ${
    where ? `${where}, so nothing is lost.` : 'I saved a copy first, so nothing is lost.'
  }`
}

/**
 * Where its work was saved, in one phrase: "Saved first on the branch rescue/109-x" or "Saved
 * first on 6 branches (rescue/109-x-wepush-admin, …) and in .superagent/from-agents/wt-…-unsaved".
 */
export function savedWhere(branches: readonly string[], folder: string | null | false): string {
  const parts: string[] = []
  if (branches.length === 1) parts.push(`on the branch ${branches[0]}`)
  else if (branches.length > 1) parts.push(`on ${branches.length} branches (${branches[0]}, …)`)
  if (folder) parts.push(`in ${folder}`)
  return parts.length ? `Saved first ${parts.join(' and ')}` : ''
}

/**
 * What deleting it loses, in one plain line with where: "Not saved: fe-release/data/ (too big to
 * copy). Deleting removes it." Saving never blocks a Delete the person asked for (2026-12-15).
 */
export function lostWords(lost: readonly string[]): string {
  if (!lost.length) return ''
  const shown = lost.slice(0, 2).join('; ')
  const more = lost.length > 2 ? ` and ${lost.length - 2} more` : ''
  return `Not saved: ${shown}${more}. Delete still deletes the agent.`
}

/** Why an agent is kept, in plain words. */
export function keepWords(why: 'running' | 'save-failed' | 'unreadable' | 'shared'): string {
  if (why === 'running') return 'It is still working, so it stays.'
  if (why === 'save-failed') return 'I could not save its work safely, so it stays.'
  if (why === 'shared') return 'Another chat uses its folder, so it stays.'
  return 'I could not check its folder, so it stays.'
}

/** A short safe name for a rescue branch: "rescue/186-ticket-start-times-placeholder". */
export function rescueName(ticket: number | null, title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '')
  return `rescue/${[ticket != null ? String(ticket) : '', slug].filter(Boolean).join('-') || 'agent'}`
}

/** Which of the plan's tick-able agents the person's answers send to deletion. */
export function deletable(
  items: readonly TriageItem[],
  answers: Readonly<Record<string, 'delete' | 'keep'>>
): string[] {
  return items
    .filter((i) => i.verdict === 'clear' || (i.verdict === 'ask' && answers[i.chatId] === 'delete'))
    .map((i) => i.chatId)
}
