/**
 * The voice session on the dot ("talk to it and it acts"): the rules, with no
 * Electron and no timers of their own, so they can be tested.
 *
 * Audio stays in the dictation engine on the Mac (Apple's on-device
 * transcriber); only the words of a finished sentence go to the agent. The
 * session cuts the stream into sentences at a pause, sends each one as it ends
 * (a second sentence while the agent works reaches the same conversation as a
 * follow-up), and treats a spoken "stop" or "wait" as the Stop path: the same
 * stop the banner and ⌥Esc use. It never decides anything about permissions:
 * every action the agent then takes goes through the existing computer-use
 * rules, the review pause and the person's approvals.
 */

/** Silence after the last new word that ends a sentence. */
export const PAUSE_MS = 900
/** A session with nothing said for this long closes itself and frees the microphone. */
export const IDLE_END_MS = 120_000

const STOP_WORDS = new Set(['stop', 'wait', 'cancel', 'halt', 'abort', 'hold on', 'hold it'])
const FILLER = new Set(['it', 'that', 'please', 'now', 'right', 'everything', 'this', 'the', 'agent'])

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s']/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)
}

/**
 * Is this, in whole, a request to stop? Only a short utterance counts ("stop",
 * "wait", "stop it", "please stop now", "hold on"): a sentence that merely
 * contains the word ("don't stop the music", "wait for the page and click save")
 * is an instruction for the agent, never a stop. Checked on every partial so a
 * stop acts while the person is still finishing the word.
 */
export function isStopCommand(text: string): boolean {
  const w = words(text)
  if (w.length === 0 || w.length > 4) return false
  const core = w.filter((x) => !FILLER.has(x))
  if (core.length === 0) return false
  const phrase = core.join(' ')
  return STOP_WORDS.has(phrase)
}

export type VoiceAction =
  | { kind: 'none' }
  | { kind: 'stop' }
  | { kind: 'send'; text: string }

export interface VoiceState {
  /** What the engine has heard since the last sentence went. */
  partial: string
  /** When `partial` last changed (ms). */
  changedAt: number
}

export function startVoice(now: number): VoiceState {
  return { partial: '', changedAt: now }
}

/** New partial text from the engine. */
export function onPartial(s: VoiceState, text: string, now: number): VoiceState {
  const t = text.trim()
  return t === s.partial ? s : { partial: t, changedAt: now }
}

/**
 * What to do now. A stop word acts at once; a sentence is sent once nothing has
 * changed for `pauseMs`. A stop word that is only a stop is never sent as text.
 */
export function decide(s: VoiceState, now: number, pauseMs = PAUSE_MS): VoiceAction {
  if (!s.partial) return { kind: 'none' }
  if (isStopCommand(s.partial)) return { kind: 'stop' }
  if (now - s.changedAt >= pauseMs) return { kind: 'send', text: s.partial }
  return { kind: 'none' }
}

/** The final text for a sentence the engine closed: a lone stop word is a stop, not a message. */
export function finalAction(heard: string): VoiceAction {
  const t = heard.trim()
  if (!t) return { kind: 'none' }
  if (isStopCommand(t)) return { kind: 'stop' }
  return { kind: 'send', text: t }
}
