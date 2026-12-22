/**
 * The set-and-forget settings of a chat (mode, Keep going, routing, answers, browser) live behind
 * one button under the message box (components/ChatSettings.tsx). What is on the button itself is
 * decided here: the mode always, because it is how much the agent may do, and any other setting
 * that is not at its default, so nothing that gives an agent more room is only visible inside.
 */
export type ChatMode = 'bypassPermissions' | 'acceptEdits' | 'plan' | 'ask'

export interface ChatSettingsState {
  mode: ChatMode
  keepGoing: boolean
  /** Rounds Keep going has used since the person last wrote, and its limit. */
  rounds: number
  maxRounds: number
  /** null: not a Conductor's Main chat. */
  routing: 'confirm' | 'auto' | null
  selfAnswer: boolean | null
  /** The name of the person's own browser, when the agent uses that one. */
  ownBrowser: string | null
}

export interface Notable {
  id: 'mode' | 'keep-going' | 'answers' | 'routing' | 'browser'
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
  if (s.keepGoing)
    out.push({
      id: 'keep-going',
      text: s.rounds > 0 ? `Keep going ${s.rounds}/${s.maxRounds}` : 'Keep going',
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
