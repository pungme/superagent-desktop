/**
 * Work that is ready to land: when a session finishes with commits that are not on main, the
 * Conductor proposes the merge once, as a clickable ask block, and merges only after a yes. Pure
 * decision and wording here; the watching and the sending are in main/conductor-tools.ts.
 */
import type { IdleVerdict } from './conductor-keepgoing'

export interface LandingInput {
  title: string
  /** The session's number, shown with its title the first time. */
  ticket: number | null
  branch?: string
  unmerged: number
  files: string[]
  /** The session is idle (not working, not waiting on the person). */
  idle: boolean
  verdict: IdleVerdict['kind']
  reply: string
  /** Other live sessions, to say what overlaps. */
  others: { title: string; files: string[] }[]
  /** Other idle sessions that also have unmerged work. */
  alsoReady: string[]
  /** A merge is running in this project right now. */
  mergeRunning: boolean
  /** What was asked for this session last time (same signature = nothing changed). */
  askedBefore: string | null
  /** The project's own rules say agents push to main themselves. */
  pushesToMain: boolean
}

export type LandingAdvice =
  { ask: false; why: string } | { ask: true; signature: string; text: string }

/** What the work looked like when we asked: asking again needs this to change. */
export const landingSignature = (unmerged: number, files: string[]): string =>
  `${unmerged}|${[...files].sort().join(',')}`

/** A project whose own CLAUDE.md has agents push to main themselves needs no merge ask. */
export function projectPushesToMain(claudeMd: string): boolean {
  return /\bpush(?:es)? (?:directly )?to main\b|\bpush without asking\b|\bcommit(?: and|\+)? push(?:ed)? (?:finished work )?to main\b|\bagents? push(?:es)? (?:to )?main\b/i.test(
    claudeMd
  )
}

const TESTS_FAILING =
  /\b(?:tests?|checks?|build|typecheck|lint)\b[^.\n]{0,40}\b(?:fail(?:ed|ing|s)?|broken|red|not passing)\b|\b(?:fail(?:ed|ing|s)?)\b[^.\n]{0,20}\btests?\b/i

export function landingAdvice(i: LandingInput): LandingAdvice {
  const no = (why: string): LandingAdvice => ({ ask: false, why })
  if (!i.unmerged) return no('nothing unmerged')
  if (i.pushesToMain) return no('the project pushes to main itself')
  if (!i.idle) return no('still working or waiting on the person')
  if (i.verdict !== 'finished') return no('not clearly finished')
  if (TESTS_FAILING.test(i.reply.slice(-600))) return no('its tests are not passing')
  if (i.mergeRunning) return no('another merge is running')
  const signature = landingSignature(i.unmerged, i.files)
  if (i.askedBefore === signature) return no('already asked, nothing changed')

  const overlap = i.others
    .map((o) => ({ title: o.title, shared: o.files.filter((f) => i.files.includes(f)) }))
    .filter((o) => o.shared.length)
  const name = `"${i.title || 'Untitled'}"${i.ticket != null ? ` (#${i.ticket})` : ''}`
  const files =
    i.files.slice(0, 5).join(', ') + (i.files.length > 5 ? ` +${i.files.length - 5} more` : '')
  const text =
    `[Superagent] ${name} finished and is ready to land: ${i.unmerged} commit${i.unmerged === 1 ? '' : 's'}` +
    `${i.branch ? ` on ${i.branch}` : ''} not on main${files ? `, touching ${files}` : ''}. ` +
    (overlap.length
      ? `It overlaps with ${overlap.map((o) => `"${o.title}" (${o.shared.slice(0, 2).join(', ')})`).join('; ')}: expect a conflict if both land. `
      : 'No other agent touches the same files. ') +
    `Check the project's CLAUDE.md for its own rules first. Ask the person ONCE, as an ask block with these options in this order: ` +
    `"Merge into main" (hint: the commits, the files and any overlap), "Merge and close the agent", "Keep branch, not yet". ` +
    `Merge only after they pick a merge option, then report the result in one line and close the agent only if they chose that. ` +
    (i.alsoReady.length
      ? `Other agents are ready too (${i.alsoReady.map((t) => `"${t}"`).join(', ')}): offer them one at a time, the one the others build on first, not all at once.`
      : '')
  return { ask: true, signature, text: text.trim() }
}
