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

/** What became of an agent's folder before an automatic close. */
export type CloseVerdict =
  /** Nothing would be lost (now): the close may go ahead. */
  | 'close'
  /** It could not be settled with certainty: the agent stays open and the person is asked once. */
  | 'ask'
  /** It must stay as it is for now (it runs, or this instance may not write): no question. */
  | 'keep'

export interface CloseSettle {
  verdict: CloseVerdict
  /** One plain sentence for the person (no commit / branch / file-type words). */
  words: string
  /** The raw facts: what was found and what was done, for logs and a Details toggle. */
  details: string[]
  /** Something had to be saved, committed, moved or removed first. */
  acted: boolean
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
