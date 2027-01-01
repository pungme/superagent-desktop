import type { ConductorSession } from '../../../shared/conductor'
import { settledLine } from '../../../shared/ask-link'
import { useAskView } from '../lib/ask-views'
import { waitsFor } from './DecisionPointer'
import { SignInAsk } from './SignInCard'

function DecideLine({
  s,
  failed,
  onDecide
}: {
  s: Pick<ConductorSession, 'approval' | 'ask'>
  failed?: string
  onDecide: () => void
}): React.JSX.Element {
  const line = waitsFor(s)
  return (
    <>
      <button
        className="cr-decide"
        data-testid="conductor-decide"
        title={`${line}\nDecide it above the Conductor's message box`}
        onClick={(e) => {
          e.stopPropagation()
          onDecide()
        }}
      >
        <span>{line}</span>
        <u>Decide</u>
      </button>
      {failed && (
        <span className="cr-failed" role="alert" data-testid="conductor-send-failed">
          Not sent: {failed}
        </span>
      )}
    </>
  )
}

/**
 * What an agent's card in the Conductor list says while it waits for the person: one line, and Decide, which
 * brings its card up above the Conductor's message box (DecisionCard.tsx). Nothing is answered here
 * (2026-12-30: every question used to be asked twice). Once answered the card shows "Sent: …"
 * (lib/card-answer.ts). When the Conductor only THINKS the person is needed (`check`) there is nothing to
 * decide: a quiet "Check this agent" link, never amber.
 */
export function ConductorCardAsk({
  s,
  sent,
  failed,
  compact,
  onDecide,
  onCheck
}: {
  s: Pick<
    ConductorSession,
    'chatId' | 'ask' | 'approval' | 'check' | 'status' | 'signIn'
  >
  /** What was just sent from this card ("Yes, run it"). */
  sent?: string
  /** Why the last answer did not go. */
  failed?: string
  /** The compact column's smaller card. */
  compact?: boolean
  /** Bring its decision up in the Conductor's chat. */
  onDecide: () => void
  onCheck: () => void
}): React.JSX.Element | null {
  // The agent's open question, as one question across its copies (lib/ask-views.ts): answered or
  // set aside anywhere (its chat, the Conductor's relayed copy, a phone) shows here too.
  // A sign-in that expired is not a question of the agent's: its own row (SignInAsk), no ledger.
  const req =
    s.ask && !s.signIn && s.status !== 'closed'
      ? { chatId: s.chatId, at: null, spec: s.ask, open: true }
      : null
  const view = useAskView(req)
  if (s.status === 'closed') return null
  if (s.signIn) return <SignInAsk wait={s.signIn} />
  if (sent)
    return (
      <span className="cr-sent" data-testid="conductor-sent" title={`Sent: ${sent}`}>
        <i aria-hidden="true" />
        Sent: {sent}
      </span>
    )
  if (s.approval) return <DecideLine s={s} failed={failed} onDecide={onDecide} />
  if (req && view && (view.state === 'answered' || view.state === 'gone'))
    return (
      <span className="cr-sent" data-testid="conductor-ask-settled" title={settledLine(view)}>
        <i aria-hidden="true" />
        {settledLine(view)}
      </span>
    )
  if (req)
    return <DecideLine s={s} failed={failed} onDecide={onDecide} />
  if (s.check && !compact)
    return (
      <button className="cr-check" data-testid="conductor-check" title={s.check} onClick={onCheck}>
        Check this agent
      </button>
    )
  return null
}
