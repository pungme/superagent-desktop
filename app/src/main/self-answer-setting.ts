/**
 * Settings → Conductor → "Answer simple questions for me": the Conductor may answer an agent's
 * low-risk question by itself when a saved decision of the person settles it (shared/ask-answer.ts).
 * On by default for that class; '0' turns it off. Main-owned, so an agent's shell or a stale window
 * copy cannot switch it back on.
 */
import { kvGet } from './store'

export const SELF_ANSWER_KEY = 'conductor.selfAnswer'

export function selfAnswerOn(): boolean {
  try {
    return kvGet(SELF_ANSWER_KEY) !== '0'
  } catch {
    return true
  }
}
