import type { ConductorSession } from '../../../shared/conductor'
import { Choices } from './Choices'

/**
 * What an agent's card offers the person, and only when there is something to do (2026-11-29, "it
 * says it needs me but i cant do anything?"). An ask block shows its options; a plain-text
 * question the agent ended on shows as a question with Yes / No when a yes or a no answers it, and
 * always a Reply that opens the agent with its composer focused. When the Conductor only THINKS the
 * person is needed (`check`) there is nothing to click, so a quiet "Check this agent" link, never
 * the amber state. Approvals have their own Approve / Deny row in the card.
 */
export function ConductorCardAsk({
  s,
  onAnswer,
  onReply,
  onCheck
}: {
  s: Pick<ConductorSession, 'chatId' | 'ask' | 'approval' | 'check' | 'status'>
  onAnswer: (text: string) => void
  onReply: () => void
  onCheck: () => void
}): React.JSX.Element | null {
  if (s.approval || s.status === 'closed') return null
  if (s.ask)
    return (
      <div
        className={`cr-question${s.ask.fromText ? ' from-text' : ''}`}
        data-testid="conductor-card-ask"
      >
        <Choices
          key={`${s.chatId}:${s.ask.question ?? ''}:${s.ask.options.length}`}
          spec={s.ask}
          onAnswer={onAnswer}
        />
        {s.ask.fromText && (
          // It asked in plain words: an answer of your own is always one click away.
          <button className="cr-reply" data-testid="conductor-card-reply" onClick={onReply}>
            Reply…
          </button>
        )}
      </div>
    )
  if (s.check)
    return (
      <button className="cr-check" data-testid="conductor-check" title={s.check} onClick={onCheck}>
        Check this agent
      </button>
    )
  return null
}
