/**
 * One permission request can show in several places at once: the Conductor's strip above Main's
 * message box, the agent's card in the agents list, and the agent's own chat (opened beside Main or
 * on its own). They all answer the same gate in main (`resolveGate`), so it is ONE request. Whoever
 * answers it says so here, and every other copy hides it in the same frame instead of waiting for
 * main's round trip (2026-12-01, "why is the CTA different???").
 */
export const PERMISSION_ANSWERED = 'cove:permission-answered'

export interface PermissionAnswered {
  requestId: string
  allow: boolean
  /** "Always allow", the rest of the turn, or "Allow for 1 hour" once main said what came of it ('changed': nothing). */
  how?: 'always' | 'hour' | 'changed' | 'turn'
}

export function announceAnswered(requestId: string, allow: boolean, how?: PermissionAnswered['how']): void {
  window.dispatchEvent(
    new CustomEvent<PermissionAnswered>(PERMISSION_ANSWERED, { detail: { requestId, allow, ...((allow || how === 'changed') && how ? { how } : {}) } })
  )
}

/** Calls `on` for every answer given anywhere in this window; returns the unsubscribe. */
export function onAnswered(on: (a: PermissionAnswered) => void): () => void {
  const h = (e: Event): void => on((e as CustomEvent<PermissionAnswered>).detail)
  window.addEventListener(PERMISSION_ANSWERED, h)
  return () => window.removeEventListener(PERMISSION_ANSWERED, h)
}

/** A failed answer (already settled elsewhere, say): the copies show it again. */
export const PERMISSION_UNANSWERED = 'cove:permission-unanswered'
export function announceUnanswered(requestId: string): void {
  window.dispatchEvent(new CustomEvent(PERMISSION_UNANSWERED, { detail: { requestId } }))
}
export function onUnanswered(on: (requestId: string) => void): () => void {
  const h = (e: Event): void => on((e as CustomEvent<{ requestId: string }>).detail.requestId)
  window.addEventListener(PERMISSION_UNANSWERED, h)
  return () => window.removeEventListener(PERMISSION_UNANSWERED, h)
}

/** An agent's question answered in the card above the Conductor's message box and sent: its card in the list says "Sent: …". */
export interface QuestionSent {
  chatId: string
  /** Which question (`requestKey`), so a newer one is never hidden by this answer. */
  key: string
  text: string
}
export const QUESTION_SENT = 'cove:question-sent'
export function announceQuestionSent(detail: QuestionSent): void {
  window.dispatchEvent(new CustomEvent(QUESTION_SENT, { detail }))
}
export function onQuestionSent(on: (a: QuestionSent) => void): () => void {
  const h = (e: Event): void => on((e as CustomEvent<QuestionSent>).detail)
  window.addEventListener(QUESTION_SENT, h)
  return () => window.removeEventListener(QUESTION_SENT, h)
}
