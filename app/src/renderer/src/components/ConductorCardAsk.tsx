import { useState } from 'react'
import type { ConductorSession } from '../../../shared/conductor'
import { Choices } from './Choices'

/** Questions put aside with "Not now" (this session): nothing was sent, the agent still waits. */
const setAside = new Set<string>()
const askKey = (chatId: string, q: string | undefined, n: number): string => `${chatId}:${q ?? ''}:${n}`

/**
 * What an agent's card in the Conductor list asks of the person, answered right there
 * (2026-11-30: "The needs u should show clearly what it needs with options etc only … Also option
 * to reply directly on conductor page"). Only an ask block asks: its question, its options as
 * buttons and an "Other…" field for an answer of your own; one click sends it to the agent exactly
 * as a click in its chat does. Permissions keep their own Allow / Deny row in the card. Once
 * answered the card shows "Sent: …" (lib/card-answer.ts). When the Conductor only THINKS the person
 * is needed (`check`) there is nothing to click: a quiet "Check this agent" link, never amber.
 */
export function ConductorCardAsk({
  s,
  sent,
  failed,
  compact,
  onAnswer,
  onCheck
}: {
  s: Pick<ConductorSession, 'chatId' | 'ask' | 'approval' | 'check' | 'status'>
  /** What was just sent from this card ("Yes, run it"). */
  sent?: string
  /** Why the last answer did not go. */
  failed?: string
  /** The compact column's smaller card. */
  compact?: boolean
  onAnswer: (text: string) => void
  onCheck: () => void
}): React.JSX.Element | null {
  const [, bump] = useState(0)
  if (s.status === 'closed') return null
  if (sent)
    return (
      <span className="cr-sent" data-testid="conductor-sent" title={`Sent: ${sent}`}>
        <i aria-hidden="true" />
        Sent: {sent}
      </span>
    )
  if (s.approval) return null
  if (s.ask && setAside.has(askKey(s.chatId, s.ask.question, s.ask.options.length))) {
    const key = askKey(s.chatId, s.ask.question, s.ask.options.length)
    return (
      <span className="cr-aside" data-testid="conductor-ask-aside">
        Question set aside
        <button
          className="cr-check"
          data-testid="conductor-ask-show"
          onClick={() => {
            setAside.delete(key)
            bump((n) => n + 1)
          }}
        >
          Show
        </button>
      </span>
    )
  }
  if (s.ask)
    return (
      <div className={`cr-question${compact ? ' compact' : ''}`} data-testid="conductor-card-ask">
        <Choices
          key={`${s.chatId}:${s.ask.question ?? ''}:${s.ask.options.length}`}
          spec={s.ask}
          other
          onAnswer={onAnswer}
        />
        <button
          className="cr-check"
          data-testid="conductor-ask-dismiss"
          title="Hide this question without answering. The agent keeps waiting; Show brings it back."
          onClick={() => {
            setAside.add(askKey(s.chatId, s.ask?.question, s.ask?.options.length ?? 0))
            bump((n) => n + 1)
          }}
        >
          Not now
        </button>
        {s.ask.next && (
          <span className="cr-next" data-testid="conductor-ask-next">
            {s.ask.next}
          </span>
        )}
        {failed && (
          <span className="cr-failed" role="alert" data-testid="conductor-send-failed">
            Not sent: {failed}
          </span>
        )}
      </div>
    )
  if (s.check && !compact)
    return (
      <button className="cr-check" data-testid="conductor-check" title={s.check} onClick={onCheck}>
        Check this agent
      </button>
    )
  return null
}
