/**
 * The set-and-forget settings of a chat (mode, Until done, routing, answers, browser) live behind
 * one button under the message box (components/ChatSettings.tsx). What is on the button itself is
 * decided here: the mode always, because it is how much the agent may do, and any other setting
 * that is not at its default, so nothing that gives an agent more room is only visible inside.
 */
import { limitsText, MAX_CONTINUES, MAX_NO_PROGRESS, type UntilDoneState } from '../../../shared/keep-until-done'

export type ChatMode = 'bypassPermissions' | 'acceptEdits' | 'plan' | 'ask'

export interface ChatSettingsState {
  mode: ChatMode
  /** The chat of an app somebody else made: its agent reaches that app's files and nothing else, whatever the mode. */
  confined?: boolean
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

/** Until done, On: the one line beside the choice. */
export function untilDoneHint(main: boolean): string {
  return main
    ? 'Carries on when its agents stop with work left, within limits'
    : 'Sent on when it stops, until it says done, within limits'
}

/**
 * Said under the row while Until done is on: five lines in the hint's place left Off with a hole.
 * What it promises is what it does: it spots, it does not guard.
 */
export function untilDoneDetails(o: { main: boolean; costKnown: boolean; mode: ChatMode }): string {
  const full = o.mode === 'bypassPermissions'
  return [
    `At most ${limitsText(o.costKnown)} or ${MAX_NO_PROGRESS} tries with no progress.`,
    ' It waits when it spots a question or a step that is yours, but can miss one.',
    o.main ? ' A merge or release it says is next does not stop it.' : '',
    ' It approves nothing: Mode and a Conductor’s Auto-allow decide what asks you first',
    full ? ', and Full access runs most commands without asking' : ''
  ].join('')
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
    s.confined
      ? { id: 'mode', text: 'Only this agent', changed: true }
      : {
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
  if (s.ownBrowser && !s.confined) out.push({ id: 'browser', text: s.ownBrowser, changed: true })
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
