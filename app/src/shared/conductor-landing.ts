/**
 * Work that is ready to land: when a session finishes with commits that are not on main, the
 * Conductor proposes the merge once, as a clickable ask block, and merges only after a yes. Pure
 * decision and wording here; the watching and the sending are in main/conductor-tools.ts.
 */
import type { IdleVerdict } from './conductor-keepgoing'
import { MAX_REVIEWS, verifiedLine, workSignature, type ReviewInfo } from './conductor-review'
import { hasRealDataEvidence } from './conductor'

export interface LandingInput {
  title: string
  /** The session's number, shown with its title the first time. */
  ticket: number | null
  branch?: string
  unmerged: number
  /** The count may be off (its base is stale): no landing proposal rests on it. */
  approx?: boolean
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
  /** Its independent review, when it has had one (optional: older callers have none). */
  review?: ReviewInfo | null
  /** The rules say this work gets a reviewer before it is proposed (see reviewDecision). */
  reviewNeeded?: boolean
  /** Why no review was run, to say so in the proposal (e.g. trivial change). */
  reviewSkip?: string
}

export type LandingAdvice =
  { ask: false; why: string; verify?: string } | { ask: true; signature: string; text: string }

/** What the work looked like when we asked: asking again needs this to change. */
export const landingSignature = workSignature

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
  if (i.approx) return no('the unmerged count is approximate (stale base)')
  if (i.pushesToMain) return no('the project pushes to main itself')
  if (!i.idle) return no('still working or waiting on the person')
  if (i.verdict !== 'finished') return no('not clearly finished')
  if (TESTS_FAILING.test(i.reply.slice(-600))) return no('its tests are not passing')
  if (i.mergeRunning) return no('another merge is running')
  // Never propose landing on a failed, running or unclear review; unreviewed work that needs one waits for it.
  const rv = i.review
  const current = rv?.signature === landingSignature(i.unmerged, i.files)
  if (rv?.state === 'reviewing') return no('its review is running')
  if (rv?.state === 'needs-fixes' && current) return no('its review failed: fixes first')
  if (rv?.state === 'inconclusive' && current) return no('its review was inconclusive')
  if (rv?.state === 'needs-fixes' && rv.rounds >= MAX_REVIEWS)
    return no('its re-review still failed: the person decides')
  if (i.reviewNeeded && !(rv?.state === 'verified' && current)) return no('review it first')
  const signature = landingSignature(i.unmerged, i.files)
  if (i.askedBefore === signature) return no('already asked, nothing changed')
  // A UI change needs real-data evidence before it is called done or proposed for landing.
  // (A passed independent review carries its own evidence.)
  if (
    !(rv?.state === 'verified' && current) &&
    !i.reviewSkip &&
    i.files.some((f) => /\.(tsx|css|html)$|renderer\//.test(f)) &&
    !hasRealDataEvidence(i.reply)
  )
    return {
      ask: false,
      why: 'no real-data evidence',
      verify: `[Superagent] "${i.title || 'Untitled'}"${i.ticket != null ? ` (#${i.ticket})` : ''} finished a UI change but its report shows no test with real-shaped data. Do not tell the person it is done and do not propose landing it. Send that session the verification request (conductor_send_to_session): test with copies of the real stores, long outputs, errors, images, thousands of messages, 17+ agents, a running agent, light and dark, all of it headless, attach the real-data screenshots, and re-open the exact view from any screenshot the bug came with. Until it reports back, say plainly to the person that it was not tested with real data.`
    }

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
    (rv?.state === 'verified' && current
      ? verifiedLine(rv)
      : i.reviewSkip
        ? `No independent review was run: ${i.reviewSkip}. `
        : '') +
    `Check the project's CLAUDE.md for its own rules first. Ask the person ONCE, as an ask block with these options in this order: ` +
    `"Merge into main" (hint: the commits, the files and any overlap), "Merge and close the agent", "Keep branch, not yet". ` +
    `Merge only after they pick a merge option, then report the result in one line and close the agent only if they chose that. ` +
    (i.alsoReady.length
      ? `Other agents are ready too (${i.alsoReady.map((t) => `"${t}"`).join(', ')}): offer them one at a time, the one the others build on first, not all at once.`
      : '')
  return { ask: true, signature, text: text.trim() }
}
