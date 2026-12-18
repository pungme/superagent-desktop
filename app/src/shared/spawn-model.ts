/**
 * Which model a new Conductor agent starts on (token audit 2026-12-18, item 4).
 *
 * A read-only check costs a third on Sonnet of what it costs on Opus, and about 70 check / monitor /
 * closeout / audit agents a week ran on Opus. So an agent that only LOOKS starts on Sonnet:
 * a reviewer (conductor_review, role reviewer), or one whose title names a check, monitor, review,
 * audit or close-out, and whose brief asks for no change. Anything that edits code, merges or
 * releases keeps the model it would have had: a builder or release role, or any word of fixing,
 * changing, committing, pushing, merging, releasing or deploying in the title or brief (`CHANGE`).
 * Stricter than copy-plan.ts's list on purpose: "landing page" or "any update?" is not a change.
 * Only for Claude, and only down from Fable / Opus / Default: an app already on Sonnet or Haiku
 * is left alone.
 *
 * Shared between main and renderer, so no Electron or Node imports.
 */
import { modelFamily } from './model-fallback'

export const CHECK_MODEL = 'sonnet'

/**
 * kv: a check agent that was lifted back to the usual model (it was asked for a change). A window
 * that still holds the old pick in its state must not start it on Sonnet again (agent.ts).
 */
export const CHECK_LIFTED_KEY = 'conductor.checkLifted:'

/** A brief that opens by making the agent an independent reviewer that must not edit. */
const REVIEWER_BRIEF = /^\s*(?:ROLE: reviewer\b|you are an? (?:independent )?reviewer\b)/i

/** The words a check agent's title (or the brief's first line) carries. */
const CHECK_WORDS =
  /\b(check\w*|verif\w*|monitor\w*|watch\w*|review\w*|audit\w*|close-?out|closeout|status|inspect\w*|confirm\w*|look(s|ing)? at|smoke[- ]test\w*)\b/i

/** Words that ask an agent to change something: code, git, a release, a ticket. */
const CHANGE =
  /\b(fix|fixes|fixed|fixing|implement\w*|chang(e|ing) (it|the|this|that|a|an|its|their)\b|edit\w*|refactor\w*|commit\w*|push\w*|merg\w*|releas\w*|deploy\w*|bump\w*|patch\w*|rewrit\w*|delet\w*|remov\w*|renam\w*|migrat\w*|ship\w*|install\w*|upgrad\w*|publish\w*|submit\w*|tag (it|the|a|v)\b|land (it|the|this|that)\b|add (a|an|the|it)\b|write (a|an|the|it)\b|creat\w*|build (it|the|a)\b|update (the|it|its|a)\b)/i

/**
 * A text that asks for a change. Any change word counts, even next to "do not touch X": a builder's
 * brief often says what to leave alone, and a wrong guess here costs quality, not just a folder.
 */
export function asksForChange(text: string): boolean {
  return CHANGE.test(text)
}

export interface SpawnModelInput {
  /** The Conductor's role for the agent (conductor-roles.ts), if it gave one. */
  role?: string | null
  /** A reviewer made by conductor_review. */
  reviewer?: boolean
  title?: string | null
  brief: string
  /** The agent the chat will run (only Claude has the models). */
  provider: string
  /** The model the agent would start on otherwise: the app's default pick (Default = ''). */
  appModel?: string | null
}

/** 'sonnet' for a read-only check agent, else null (start on the usual model). */
export function spawnModelFor(i: SpawnModelInput): string | null {
  if (i.provider !== 'claude') return null
  const fam = modelFamily(i.appModel ?? '')
  // Default, Fable, Opus (and Mythos) are what a check is moved down from; Sonnet / Haiku stay.
  if (fam === 'sonnet' || fam === 'haiku') return null
  if (i.appModel && !fam && i.appModel !== 'default') return null
  if (i.role === 'builder' || i.role === 'release') return null
  // A reviewer: made by conductor_review, given the reviewer role, or briefed as one ("You are an
  // independent reviewer… never edit"). Its brief names the change it reviews ("fix", "push"), so
  // its words are not read for change words. Real data (11-18 Dec): 21 such briefs, none edited.
  if (i.reviewer || i.role === 'reviewer' || REVIEWER_BRIEF.test(i.brief)) return CHECK_MODEL
  const firstLine = i.brief.split('\n').find((l) => l.trim()) ?? ''
  if (!CHECK_WORDS.test(i.title ?? '') && !CHECK_WORDS.test(firstLine)) return null
  // Any other check: only with no change word anywhere (23 of 72 check-titled agents in that
  // week did edit or commit, and their briefs said so).
  if (asksForChange(`${i.title ?? ''}\n${i.brief}`)) return null
  return CHECK_MODEL
}

/**
 * A message to an agent that was started on Sonnet as a check: does it now ask for a change? Then
 * the agent goes back to the usual model before the message (main/conductor-tools.ts).
 */
export function liftCheckModel(message: string): boolean {
  return asksForChange(message)
}
