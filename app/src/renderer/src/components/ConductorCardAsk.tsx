import type { ConductorSession } from '../../../shared/conductor'
import { Choices } from './Choices'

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
  if (s.status === 'closed') return null
  if (sent)
    return (
      <span className="cr-sent" data-testid="conductor-sent" title={`Sent: ${sent}`}>
        <i aria-hidden="true" />
        Sent: {sent}
      </span>
    )
  if (s.approval) return null
  if (s.ask)
    return (
      <div className={`cr-question${compact ? ' compact' : ''}`} data-testid="conductor-card-ask">
        <Choices
          key={`${s.chatId}:${s.ask.question ?? ''}:${s.ask.options.length}`}
          spec={s.ask}
          other
          onAnswer={onAnswer}
        />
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
