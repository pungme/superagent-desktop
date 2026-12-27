/**
 * The set-and-forget settings of a chat (mode, Until done, routing, answers, browser) live behind
 * one button under the message box (components/ChatSettings.tsx). What is on the button itself is
 * decided here: the mode always, because it is how much the agent may do, and any other setting
 * that is not at its default, so nothing that gives an agent more room is only visible inside.
 */
import { MAX_CONTINUES, type UntilDoneState } from '../../../shared/keep-until-done'

export type ChatMode = 'bypassPermissions' | 'acceptEdits' | 'plan' | 'ask'

export interface ChatSettingsState {
  mode: ChatMode
  /** "Until done" (shared/keep-until-done.ts): on, how often it was sent on, why it stands still. */
  untilDone: UntilDoneState
  /** null: not a Conductor's Main chat. */
  routing: 'confirm' | 'auto' | null
  selfAnswer: boolean | null
  /** The name of the person's own browser, when the agent uses that one. */
  ownBrowser: string | null
}

export interface Notable {
  id: 'mode' | 'until-done' | 'answers' | 'routing' | 'browser'
  text: string
  /** Not at its default. */
  changed: boolean
}

const MODE_WORDS: Record<ChatMode, string> = {
  bypassPermissions: 'Full access',
  ask: 'Asks first',
  acceptEdits: 'Edits',
  plan: 'Plan only'
}

/** What the button names, most important first (the end gives way to "+N" when there is no room). */
export function notableSettings(s: ChatSettingsState): Notable[] {
  const out: Notable[] = [
    {
      id: 'mode',
      text: MODE_WORDS[s.mode] ?? MODE_WORDS.bypassPermissions,
      changed: s.mode !== 'bypassPermissions'
    }
  ]
  if (s.untilDone.on)
    out.push({
      id: 'until-done',
      text: s.untilDone.count > 0 ? `Until done ${s.untilDone.count}/${MAX_CONTINUES}` : 'Until done',
      changed: true
    })
  if (s.selfAnswer) out.push({ id: 'answers', text: 'Answers obvious', changed: true })
  if (s.routing === 'auto') out.push({ id: 'routing', text: 'Auto routing', changed: true })
  if (s.ownBrowser) out.push({ id: 'browser', text: s.ownBrowser, changed: true })
  return out
}

/**
 * How many of the names fit whole in `room` pixels, the "+N" for the rest included. Never fewer
 * than one: the mode always shows.
 */
export function namesThatFit(room: number, widths: number[], more: number): number {
  let used = 0
  let fit = 0
  for (let i = 0; i < widths.length; i++) {
    used += widths[i]
    const rest = i < widths.length - 1 ? more : 0
    if (used + rest <= room) fit = i + 1
  }
  return Math.max(1, fit)
}
