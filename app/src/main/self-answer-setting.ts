/**
 * Settings → Conductor → "Let the Conductor answer obvious questions for you": the Conductor may
 * answer an agent's low-risk question by itself (shared/ask-answer.ts). OFF by default (2026-12-21,
 * a user found the Conductor deciding too fast without them knowing): every agent question reaches
 * the person unless they switched this on themselves. Only '1', which only the Settings switch
 * writes, turns it on; a store with no value (every existing user who never touched it) is off.
 * Main-owned, so an agent's shell or a stale window copy cannot switch it on.
 */
import { kvGet } from './store'

export const SELF_ANSWER_KEY = 'conductor.selfAnswer'

/** Pure: whether the stored value means on. */
export function selfAnswerOnFrom(stored: string | null | undefined): boolean {
  return stored === '1'
}

export function selfAnswerOn(): boolean {
  try {
    return selfAnswerOnFrom(kvGet(SELF_ANSWER_KEY))
  } catch {
    return false
  }
}
