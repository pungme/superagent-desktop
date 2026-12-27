/**
 * "Answers: Off / Obvious", per Conductor (2026-12-21: first one switch in Settings, then the person:
 * "lets do it per conductor please. show option at the bottom", a pill in Main's composer bar beside
 * Routing). Obvious = the Conductor may answer an agent's obvious, low-risk question by itself
 * (shared/ask-answer.ts). OFF by default for every Conductor: only '1', which only the pill or the
 * Settings overview writes, turns it on, so every existing project starts off. The short-lived global
 * key `conductor.selfAnswer` is not read. Main-owned (shared/kv-owned.ts), so an agent's shell or a
 * stale window copy cannot switch it on.
 */
import { kvGet, kvSet } from './store'

export const SELF_ANSWER_PREFIX = 'conductor.selfAnswer:'

/** Pure: whether the stored value means on. */
export function selfAnswerOnFrom(stored: string | null | undefined): boolean {
  return stored === '1'
}

/** Whether this project's Conductor may answer obvious questions for the person. */
export function selfAnswerOn(workspaceId: string | null | undefined): boolean {
  if (!workspaceId) return false
  try {
    return selfAnswerOnFrom(kvGet(SELF_ANSWER_PREFIX + workspaceId))
  } catch {
    return false
  }
}

export function setSelfAnswer(workspaceId: string, on: boolean): boolean {
  kvSet(SELF_ANSWER_PREFIX + workspaceId, on ? '1' : '0')
  return selfAnswerOn(workspaceId)
}
