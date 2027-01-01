/**
 * Nothing automatic closes an agent that still has unsaved work (2026-12-06: the heartbeat tidy closed
 * reviewer #230 while its folder held a file its test run wrote; the card only said "kept: unsaved
 * work" afterwards, and the person: "agent should never close something that has unsaved work!").
 *
 * The rules and the words, no I/O. `main/close-guard-core.ts` reads the folder and settles it the way
 * the delete dialog does (#308): real work is committed and kept on a `rescue/…` branch, a setting or
 * data file is compared with the project's own and copied when it differs, pictures go into the copy's
 * `.superagent/` (moved to the project when the folder goes), clear junk the agent made (logs, temp
 * files, test output) is removed. Only when it truly cannot tell does the agent stay open, and the
 * person gets one plain yes/no through Main, never a list of files to judge.
 */
import { MISSING_RUN_ASK } from './conductor-review'

/** What became of an agent's folder before an automatic close. */
export type CloseVerdict =
  /** Nothing would be lost (now): the close may go ahead. */
  | 'close'
  /** It could not be settled with certainty: the agent stays open and the person is asked once. */
  | 'ask'
  /** It must stay as it is for now (it runs, or this instance may not write): no question. */
  | 'keep'

/** What an agent still holds that closing would leave behind: its own edits, or commits not on main. */
export type KeptKind = 'unsaved' | 'unmerged'

export interface CloseSettle {
  /** Set with verdict 'keep' when real work is left (2026-12-09): the agent stays open, "Not finished". */
  kept?: KeptKind
  /** Every kind it holds: edits can hide commits that are not on main either. */
  kinds?: KeptKind[]
  verdict: CloseVerdict
  /** One plain sentence for the person (no commit / branch / file-type words). */
  words: string
  /** The raw facts: what was found and what was done, for logs and a Details toggle. */
  details: string[]
  /** Something had to be saved, committed, moved or removed first. */
  acted: boolean
  /** Set with verdict 'ask': why it could not tell. */
  why?: AskWhy
  /**
   * A part of its folder could not be read. With 'close' it closed all the same; with 'keep' another part
   * holds work. Either way folder and branch stay (`UNREAD_KEPT`), whoever asks to throw them away.
   */
  unread?: boolean
}

/** Where a path the agent left (untracked, not ignored) goes. */
export type LeftoverKind = 'junk' | 'picture' | 'work'

const JUNK_DIRS = new Set([
  'test-results',
  'playwright-report',
  'blob-report',
  'coverage',
  '.nyc_output',
  '.pytest_cache',
  '__pycache__',
  '.mypy_cache',
  '.ruff_cache',
  '.turbo',
  '.parcel-cache',
  '.cache',
  'node_modules',
  'DerivedData',
  '.build'
])
const JUNK_FILE = /(?:\.(?:log|tmp|temp|swp|swo|bak|orig|rej|pid|tsbuildinfo|pyc)|~)$/i
const JUNK_NAMES = new Set(['.DS_Store', 'nohup.out', 'npm-debug.log', 'Thumbs.db'])
const PICTURE = /\.(?:png|jpe?g|gif|webp|heic|tiff?|mov|mp4|webm|m4v)$/i

/**
 * Untracked path → junk (made by running things: removed), picture (a screenshot: kept in the copy's
 * `.superagent/`), or work (committed and kept). A reviewer never writes work: what it leaves that is
 * not junk is kept with its pictures, never committed into a branch.
 */
export function leftoverKind(rel: string, reviewer: boolean): LeftoverKind {
  const parts = rel.replace(/\/+$/, '').split('/').filter(Boolean)
  const base = parts[parts.length - 1] ?? ''
  if (parts.some((p) => JUNK_DIRS.has(p)) || JUNK_NAMES.has(base) || JUNK_FILE.test(base))
    return 'junk'
  if (PICTURE.test(base)) return 'picture'
  return reviewer ? 'picture' : 'work'
}

/** The commit message for work an agent left uncommitted. */
export function saveCommitMessage(ticket: number | null, title: string): string {
  const who = `${ticket != null ? `#${ticket} ` : ''}${title || 'agent'}`.trim()
  return `Saved by Superagent before closing ${who}\n\nThe agent left these changes uncommitted. Nothing was merged.`
}

/** The sentence for an agent whose work was settled and that closed. */
export function settledWords(s: {
  committed: number
  rescued: string | null
  copied: number
  moved: number
  removed: number
}): string {
  const bits: string[] = []
  if (s.committed) bits.push(`saved ${s.committed} unsaved file${s.committed === 1 ? '' : 's'}`)
  if (s.rescued && !s.committed) bits.push('kept its changes')
  if (s.copied) bits.push(`kept a copy of ${s.copied} settings file${s.copied === 1 ? '' : 's'}`)
  if (s.moved) bits.push(`kept ${s.moved} picture${s.moved === 1 ? '' : 's'} and note${s.moved === 1 ? '' : 's'}`)
  if (s.removed) bits.push(`cleared ${s.removed} temporary file${s.removed === 1 ? '' : 's'}`)
  if (!bits.length) return 'Nothing was left unsaved.'
  const s0 = bits.join(', ')
  return `${s0[0].toUpperCase()}${s0.slice(1)} first, so nothing is lost.`
}

/** Why it could not tell, in plain words (the `ask` sentence's middle). */
export type AskWhy = 'unreadable' | 'conflict' | 'too-big' | 'save-failed' | 'left-dirty'

export function askWords(why: AskWhy): string {
  if (why === 'conflict') return 'it stopped in the middle of combining changes'
  if (why === 'too-big') return 'it left more files than I can safely copy'
  if (why === 'save-failed') return 'I could not save its files safely'
  if (why === 'left-dirty') return 'some of its files would not save'
  return 'I could not read its folder'
}

/**
 * 2027-01-01, "Why u always asking me this?": a finished agent whose folder cannot be read, also not on a
 * second and third look, closes without a question, because closing leaves folder and branch where they
 * are. Unreadable is never clean: the chat is flagged (`unreadKey`), and while it is, nothing automatic
 * removes the folder unless it can be read by then and holds nothing (conductor-cleanup-core.ts).
 * Any other doubt (a half-done merge, files that would not save) is asked about as before.
 */
export const UNREAD_KEPT = 'Its folder could not be read, so the folder and its branch stay as they are.'
export const unreadKey = (chatId: string): string => `closeGuard.unread:${chatId}`
export const unreadKeptCount = (n: number): string =>
  n === 1 ? UNREAD_KEPT : `${n} folders could not be read, so they and their branches stay as they are.`

/**
 * The one question Main relays when an agent cannot be settled: plain yes/no, a recommended answer
 * first. The agent stays open until the person picks.
 */
export function closeQuestion(name: string, why: AskWhy): {
  question: string
  options: { label: string; hint: string }[]
} {
  return {
    question: `${name} is finished, but ${askWords(why)}. Close it anyway? Its folder stays untouched either way.`,
    options: [
      { label: 'Leave it open', hint: 'I look at it later' },
      { label: 'Close it', hint: 'Its folder and files stay as they are' }
    ]
  }
}

/** The `[Superagent]` notice that asks Main to relay that question (once per agent and folder state). */
export function closeAskNotice(name: string, why: AskWhy): string {
  const q = closeQuestion(name, why)
  const block = JSON.stringify({ question: q.question, multiple: false, options: q.options })
  return (
    `[Superagent] ${name} was not closed: ${askWords(why)}, so it stays open. ` +
    'Ask the person this one question with exactly this ask block, nothing technical, and do not close it yourself. ' +
    'Only if they pick "Close it", call conductor_close_session for it with unsaved_ok: true.\n\n```ask\n' +
    block +
    '\n```'
  )
}

/** How long a folder that could not be settled is left alone before it is looked at again. */
export const RECHECK_AFTER_MS = 10 * 60_000


/**
 * 2026-12-09 ("why would unsaved work be closed?", a repeat of 2026-12-06): saving the work first and
 * closing anyway was still a close the person did not choose. Now an agent whose folder holds work of
 * its own (edits not saved anywhere, or commits not on main) is NEVER closed by anything automatic or
 * by Main: it stays open as "Not finished: <what>" with one line of reason. Only the person's own
 * choice, in a confirm that says what would be left behind, closes it.
 */
export const NOT_FINISHED = 'Not finished: '

export function notFinishedWords(kind: KeptKind, reason: string): string {
  return `${NOT_FINISHED}${kind === 'unsaved' ? 'unsaved work' : 'unmerged work'}${reason ? ` (${reason})` : ''}`
}

/** A card note written by the guard (so a later clean look may take it off again). */
export const isNotFinishedNote = (note: string | null | undefined): boolean =>
  !!note && note.startsWith(NOT_FINISHED + 'unsaved work') ||
  !!note && note.startsWith(NOT_FINISHED + 'unmerged work')

/** The one line of reason: which repo and how much, never a file list. */
export function keptReason(kind: KeptKind, repos: { name: string; n: number }[]): string {
  const where = repos
    .slice(0, 2)
    .map((r) => (r.name || 'its folder') + (r.n > 0 ? ` ${r.n}` : ''))
    .join(', ')
  const more = repos.length > 2 ? ` and ${repos.length - 2} more` : ''
  return kind === 'unsaved'
    ? `files changed and not saved anywhere: ${where}${more}`
    : `commits that are not on main yet: ${where}${more}`
}

/** The confirm the person gets before closing an agent that still holds work: what would be left. */
export function closeAnywayConfirm(
  name: string,
  kind: KeptKind,
  reason: string
): { title: string; detail: string; keep: string; close: string } {
  return {
    title: `Close ${name}?`,
    detail:
      (kind === 'unsaved'
        ? 'It has unsaved work: changes in its folder that are not saved to a branch or merged.'
        : 'It has unmerged work: commits that are not on main yet.') +
      (reason ? ` (${reason}.)` : '') +
      ' Closing keeps its folder and branch for now, but the folder is deleted by the clean-up after the days you set.',
    keep: 'Keep it open',
    close: 'Close anyway'
  }
}

/** What a folder holds, as a close question says it: its own work, or why nobody can tell. */
export type HeldKind = KeptKind | AskWhy
export interface HoldingAgent {
  name: string
  kinds: HeldKind[]
  /** It works right now: closing stops it. */
  working?: boolean
  /** It got new work after the person was last asked about it. */
  again?: boolean
}
const HELD: Record<HeldKind, string> = {
  unsaved: 'unsaved work',
  unmerged: 'unmerged work',
  conflict: 'stopped halfway through combining changes',
  'too-big': 'more files than can be checked',
  'save-failed': 'files that could not be saved',
  'left-dirty': 'files that would not save',
  unreadable: 'its folder cannot be read'
}
const heldWords = (h: HoldingAgent): string =>
  [
    h.kinds.includes('unsaved') && h.kinds.includes('unmerged') ? 'unsaved and unmerged work' : h.kinds.map((k) => HELD[k]).join(', '),
    ...(h.again ? ['new work since you were last asked'] : []),
    ...(h.working ? ['still working'] : [])
  ].join(', ')

/**
 * One question for several agents that hold unfinished work (conductor_ask_close). The tool writes down
 * which agents it asks about; the numbers here are for the person to read.
 */
export function closeSeveralQuestion(held: HoldingAgent[]): {
  question: string
  /** The part that says who and what: a question that carries it told the person (`CloseAskRecord.core`). */
  core: string
  options: { label: string; hint: string }[]
} {
  const list = held.map((h) => `${h.name} (${heldWords(h)})`).join(', ')
  const core = held.length === 1 ? `Close ${list}?` : `Close these ${held.length} agents: ${list}?`
  const stops = held.some((h) => h.working) ? ' Closing stops the ones still working.' : ''
  return {
    core,
    question:
      held.length === 1
        ? `${core}${stops} Its folder and branch stay for now; the clean-up deletes the folder after the days you set.`
        : `${core}${stops} Their folders and branches stay for now; the clean-up deletes the folders after the days you set.`,
    options: [
      { label: held.length === 1 ? 'Keep it open' : 'Keep them open', hint: 'Nothing changes' },
      { label: 'Close anyway', hint: 'Nothing is merged or thrown away' }
    ]
  }
}

/** What Main does when a close is refused and there is nothing for it or the person to decide. */
export const KEPT_NEXT =
  'Next: nothing. Superagent looks again by itself and closes it when it can. Do not call this again for it and do not ask the person.'

/** What Main does about a failed review whose problems are still there. Never a question for the person. */
export function openFindingsNext(name: string, author: string): string {
  return `Not closed: ${name} found problems and ${author} has not landed a fix. Next: nothing for ${name}; it closes by itself once ${author}'s work is on main or closed, or a re-review of the same points (conductor_review with rereview_of) took its place. Do not ask the person and do not call this again for it. If ${author} does not have the findings yet, send them; if they are fixed already, check each one in the code and record it with conductor_check_review.`
}

/** The same when it found no problem and a run is missing. Never a question for the person. */
export function untestedNext(name: string, missing: string, ticket: number | null, points = false): string {
  return `Not closed: ${name} found ${points ? 'only minor points' : 'no problem'} and could not test this: ${missing} Its card says "not tested yet" and goes by itself once a new review has done that. Next: conductor_review with rereview_of: ${ticket ?? 'its number'}, ${MISSING_RUN_ASK}. Do not ask the person and do not call this again for it.`
}

/** What Main does about a review somebody checked that still has open points. Never a question for the person. */
export function openPointsNext(name: string, line: string): string {
  return `Not closed: ${name} still has open findings: ${line}. Next: get each open one fixed or show that it is not a problem, and record it with conductor_check_review (call it with the review's number alone for the list); ${name} closes by itself once none is left and the fixes are on main. Do not ask the person and do not call this again for it.`
}

/** What Main does about a reviewer that holds something it made itself. Never a question for the person. */
export function reviewerHeldNext(kind: KeptKind, name: string, author?: string): string {
  return kind === 'unsaved'
    ? `nothing. ${name} was told to save or discard those files itself, and closes by itself after that. Do not ask the person and do not call this again for it.`
    : `${name} made commits of its own. Read what they are (conductor_inspect_session) and send it one message: hand them to ${author ?? 'the author'} if they are needed, or take them back with git reset if they were only for testing. It closes by itself after that. Do not ask the person.`
}

/** What Main does about a reviewer whose folder cannot be judged. Never a question for the person. */
export function reviewerStuckNext(name: string, why: AskWhy): string {
  return `send ${name} one message: ${askWords(why)}; it should finish or undo that in its own copy (git merge --abort, git status) and repeat its VERDICT line. It closes by itself after that. Do not ask the person.`
}
export const reviewerStuckNotice = (name: string, why: AskWhy): string =>
  `[Superagent] Reviewer ${name} stays open: ${askWords(why)}. Next: ${reviewerStuckNext(name, why)}`
