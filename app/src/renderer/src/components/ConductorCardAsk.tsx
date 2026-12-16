import type { ConductorSession } from '../../../shared/conductor'
import { settledLine } from '../../../shared/ask-link'
import { putAskView, useAskView } from '../lib/ask-views'
import { LinkText, LinkedChoices } from './Choices'
import { AskImages } from './AskImages'
import { foldAsk, foldedLine, isFolded, useAskFolds } from '../lib/ask-collapse'
import { SignInAsk } from './SignInCard'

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
  onFailed,
  onCheck,
  onOpenImage
}: {
  s: Pick<
    ConductorSession,
    'chatId' | 'ask' | 'askImages' | 'approval' | 'check' | 'status' | 'signIn'
  >
  /**
   * Opens one of the question's pictures in the viewer. Without it the question shows no pictures
   * (they stay in the card's strip).
   */
  onOpenImage?: (src: string) => void
  /** What was just sent from this card ("Yes, run it"). */
  sent?: string
  /** Why the last answer did not go. */
  failed?: string
  /** The compact column's smaller card. */
  compact?: boolean
  /** The answer reached the agent (main claimed and sent it): the card's "Sent: …". */
  onAnswer: (text: string) => void
  /** It did not: the request shows again with why. */
  onFailed?: (why: string) => void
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
  const folds = useAskFolds()
  if (s.status === 'closed') return null
  if (s.signIn) return <SignInAsk wait={s.signIn} />
  if (sent)
    return (
      <span className="cr-sent" data-testid="conductor-sent" title={`Sent: ${sent}`}>
        <i aria-hidden="true" />
        Sent: {sent}
      </span>
    )
  if (s.approval) return null
  if (req && view && (view.state === 'answered' || view.state === 'gone'))
    return (
      <span className="cr-sent" data-testid="conductor-ask-settled" title={settledLine(view)}>
        <i aria-hidden="true" />
        {settledLine(view)}
      </span>
    )
  if (req && view?.state === 'aside')
    return (
      <span className="cr-aside" data-testid="conductor-ask-aside">
        Question set aside
        <button
          className="cr-check"
          data-testid="conductor-ask-show"
          onClick={() =>
            void window.cove
              .asksAnswer(req, { aside: false }, { via: 'card' })
              .then((r) => putAskView(req, r.view))
          }
        >
          Show
        </button>
      </span>
    )
  // Folded for now (lib/ask-collapse.ts): one line and "Answer"; still waiting, still Needs you.
  if (req && s.ask && isFolded(folds, s.chatId, s.ask)) {
    const ask = s.ask
    const line = foldedLine(ask)
    return (
      <button
        className={`cr-qfold${compact ? ' compact' : ''}`}
        data-testid="conductor-ask-folded"
        data-agent-off=""
        data-agent-pending=""
        aria-expanded={false}
        title={`${line}\nShow the question to answer it (→)`}
        onClick={() => foldAsk(s.chatId, ask, false)}
      >
        <span className="cr-qfold-t">
          <em>Asks you:</em> {line}
        </span>
        <span className="cr-qfold-go">Answer</span>
      </button>
    )
  }
  if (req && s.ask) {
    const ask = s.ask
    return (
      <div
        className={`cr-question${compact ? ' compact' : ''}`}
        data-testid="conductor-card-ask"
        data-agent-off=""
        data-agent-pending=""
      >
        <button
          className="cr-qhide"
          data-testid="conductor-ask-fold"
          aria-expanded={true}
          aria-label="Collapse the question for now"
          title="Collapse to one line for now (←). It still needs you; nothing is answered."
          onClick={() => foldAsk(s.chatId, ask, true)}
        >
          <svg
            viewBox="0 0 16 16"
            width="12"
            height="12"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M4 10l4-4 4 4" />
          </svg>
        </button>
        <LinkedChoices
          key={`${s.chatId}:${s.ask.question ?? ''}:${s.ask.options.length}`}
          req={req}
          via="card"
          deliver
          other
          onSent={onAnswer}
          onFailed={onFailed}
          media={
            onOpenImage && s.askImages?.length ? (
              <AskImages images={s.askImages} onOpen={onOpenImage} />
            ) : undefined
          }
        />
        <button
          className="cr-check"
          data-testid="conductor-ask-dismiss"
          title="Hide this question without answering. The agent keeps waiting; Show brings it back."
          onClick={() =>
            void window.cove
              .asksAnswer(req, { aside: true }, { via: 'card' })
              .then((r) => putAskView(req, r.view))
          }
        >
          Not now
        </button>
        {s.ask.next && (
          <span className="cr-next" data-testid="conductor-ask-next">
            <LinkText text={s.ask.next} />
          </span>
        )}
        {failed && (
          <span className="cr-failed" role="alert" data-testid="conductor-send-failed">
            Not sent: {failed}
          </span>
        )}
      </div>
    )
  }
  if (s.check && !compact)
    return (
      <button className="cr-check" data-testid="conductor-check" title={s.check} onClick={onCheck}>
        Check this agent
      </button>
    )
  return null
}
