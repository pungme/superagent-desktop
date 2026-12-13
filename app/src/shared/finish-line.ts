/**
 * The finish line (2026-12-13, "why conductor leave a lot of agent to review???"): agents whose report
 * said Done (or reviewers with a VERDICT) sat in "Waiting · stopped before finishing" with "Not finished:
 * unsaved work", because the close gate (shared/close-guard.ts) found edits in their folder and only wrote
 * a note. Now the Conductor tells the agent itself to commit and push its finished work, or to discard
 * junk. The agent decides which; Superagent never deletes or pushes anything itself, and commits that are
 * not on main yet stay ask-first (no instruction to merge them). Pure: no I/O.
 */
import type { KeptKind } from './close-guard'

/** How long the same leftover is left alone after the agent was told. */
export const FINISH_LINE_COOLDOWN_MS = 6 * 60 * 60_000

export const FINISH_LINE_TAG = '[Conductor] Your work is not finished off'

/** The message that goes to the agent. Only for unsaved edits: unmerged commits wait for the person. */
export function finishLineMessage(i: { reviewer: boolean; reason: string }): string {
  const where = i.reason ? ` (${i.reason})` : ''
  if (i.reviewer)
    return (
      `${FINISH_LINE_TAG}: your verdict is in, but your folder still has changes nobody saved${where}. ` +
      'Test output, screenshots and build files are junk: discard them yourself. If you edited something on purpose, ' +
      'commit it to your review branch. Your call. Then reply with one line saying which, and repeat your VERDICT line. Do not start new work.'
    )
  return (
    `${FINISH_LINE_TAG}: your report says done, but your folder still has uncommitted changes${where}. ` +
    'If they are finished, tested work: commit and push it to main now (the project rule lets you), then say so. ' +
    'If they are junk (build output, screenshots, logs, scratch files): discard them yourself instead. ' +
    'Your call, never leave them hanging. Reply with one line saying what you did, ending with your status line. Do not start new work.'
  )
}

/** Should this agent be told now? Only unsaved edits, only once per leftover per cooldown. */
export function shouldTellFinishLine(i: {
  kind: KeptKind
  signature: string
  lastSig?: string | null
  lastAt?: number | null
  now: number
}): boolean {
  if (i.kind !== 'unsaved') return false
  if (i.lastSig === i.signature && i.lastAt != null && i.now - i.lastAt < FINISH_LINE_COOLDOWN_MS)
    return false
  return true
}

/** One line for Main's heartbeat tidy: what was done. */
export function finishLineLine(n: number): string | null {
  return n
    ? `told ${n} finished agent${n === 1 ? '' : 's'} to commit or discard their leftover changes`
    : null
}
