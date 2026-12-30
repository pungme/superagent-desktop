import type { ConductorSession } from '../../../shared/conductor'

/**
 * An answer given on an agent's card in the Conductor list (an ask option, an "Other…" text, or
 * Allow / Deny on a permission). The card leaves Needs you at once and says "Sent: …" while the
 * agent picks it up (2026-11-30: "option to reply directly on conductor page"); main's next state
 * (the agent working, the ask gone) takes over from there.
 */
export interface CardAnswer {
  /** Which request it answered (`requestKey`), so a NEW question is never hidden by an old answer. */
  key: string
  /** What was sent, as shown: "Yes, run it", "Allowed". */
  text: string
  at: number
  /** The send failed: the request shows again with this note. */
  failed?: string
}

/** While main still shows the request it was answered, the card hides it this long at most. */
export const HOLD_MS = 20_000
/** "Sent: …" stays this long after the answer (and at least until the request is gone). */
export const SENT_MS = 6_000

/** What the card is asking right now, as a key: its open approval, else its ask block. */
export function requestKey(s: Pick<ConductorSession, 'approval' | 'ask'>): string | null {
  if (s.approval) return `approval:${s.approval.requestId}`
  if (s.ask) return `ask:${s.ask.question ?? ''}|${s.ask.options.map((o) => o.label).join('|')}`
  return null
}

export interface AnsweredView {
  s: ConductorSession
  /** "Sent: Yes, run it" on the card. */
  sent?: string
  /** "Not sent: …" on the card, the request back with it. */
  failed?: string
}

/**
 * The card as it should look given an answer just made on it. While main still reports the same
 * request (it has not caught up yet), the request is hidden and the agent reads as Working; once
 * the request is gone or another one came, main's own state shows. A failed send shows the request
 * again with why.
 */
export function withAnswer(
  s: ConductorSession,
  a: CardAnswer | undefined,
  now: number
): AnsweredView {
  if (!a) return { s }
  if (a.failed) return { s, failed: a.failed }
  const same = requestKey(s) === a.key
  const age = now - a.at
  if (same && age < HOLD_MS)
    return {
      s: {
        ...s,
        ask: undefined,
        approval: undefined,
        status: 'working',
        state: 'working',
        stateWhy: undefined,
        check: undefined
      },
      sent: a.text
    }
  // Main moved on: its state, with a short receipt. Never beside a new permission or question: "Sent: Allowed"
  // would read as if that one were allowed already.
  if (!same && !s.approval && !s.ask && age < SENT_MS) return { s, sent: a.text }
  return { s }
}

/** Whether an entry can be dropped (nothing left to show for it). */
export function answerDone(s: ConductorSession | undefined, a: CardAnswer, now: number): boolean {
  if (a.failed) return !s || requestKey(s) !== a.key
  const age = now - a.at
  return !s || (requestKey(s) === a.key ? age >= HOLD_MS : age >= SENT_MS)
}
