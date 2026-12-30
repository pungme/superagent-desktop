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
  /** Pressed as "Always allow", or for the rest of the turn. */
  how?: 'always' | 'turn'
}

export function announceAnswered(requestId: string, allow: boolean, how?: 'always' | 'turn'): void {
  window.dispatchEvent(
    new CustomEvent<PermissionAnswered>(PERMISSION_ANSWERED, { detail: { requestId, allow, ...(allow && how ? { how } : {}) } })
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
