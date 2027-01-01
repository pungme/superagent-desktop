import { useState } from 'react'
import type { GuardrailAsk } from '../../../preload'
import { CLICK_HELP, isPointerClick } from '../lib/key-use'
import { Answers } from './Answers'

/**
 * The small requests that are no command: use a saved login, use the person's own browser, do something by hand. The same in a
 * chat of its own (EasyChat) and in the one card of a Conductor's decisions (DecisionCard, `inside`).
 */
interface Props {
  ask: GuardrailAsk
  agentName: string
  who?: React.ReactNode
  tools?: React.ReactNode
  inside?: boolean
  answered?: React.ReactNode
  boxRef?: React.Ref<HTMLDivElement>
  onAnswer: (yes: boolean, always: boolean) => void
}

/** May the agent sign in with a saved login? It never sees the password: Superagent fills it. A yes is a click. */
export function LoginAsk({ ask, agentName, who, tools, inside, answered, boxRef, onAnswer }: Props): React.JSX.Element {
  const [help, setHelp] = useState(false)
  const yes = (e: React.MouseEvent, always: boolean): void => {
    if (isPointerClick({ isTrusted: e.nativeEvent.isTrusted, detail: e.detail })) onAnswer(true, always)
    else if (e.nativeEvent.isTrusted) setHelp(true)
  }
  return (
    <div
      ref={boxRef}
      className={`easy-guard easy-login-ask${inside ? ' inside' : ''}`}
      role="alertdialog"
      aria-modal="false"
      aria-label="Sign in with a saved login?"
      data-testid="login-ask"
      data-agent-off=""
      data-agent-pending=""
    >
      <div className="easy-guard-head">
        <span className="easy-guard-shield" aria-hidden>
          🔑
        </span>
        <strong>
          {who ?? agentName} wants to {ask.preview.replace(/^Sign/, 'sign')}
        </strong>
        {tools}
      </div>
      <p className="easy-guard-why">
        Superagent fills the password itself; the agent never sees it, only whether the sign-in worked.
      </p>
      {ask.why && (
        <p className="easy-guard-why" data-testid="login-why">
          {ask.why}
        </p>
      )}
      {ask.noAlways && (
        <p className="easy-guard-why" data-testid="login-no-always">
          {ask.noAlways}
        </p>
      )}
      {help && (
        <p className="easy-guard-why" role="status">
          {CLICK_HELP}
        </p>
      )}
      {answered ?? (
        <div className="easy-guard-actions">
          <Answers
            no={
              <button className="easy-guard-deny" data-testid="login-deny" onClick={() => onAnswer(false, false)}>
                Deny
              </button>
            }
            wider={
              // With a reason of its own it asks each time.
              !ask.why &&
              !ask.noAlways && (
                <button className="easy-guard-once" data-testid="login-always" onClick={(e) => yes(e, true)}>
                  Always for this project
                </button>
              )
            }
            yes={
              <button className="easy-guard-trust" data-testid="login-once" onClick={(e) => yes(e, false)}>
                Allow once
              </button>
            }
          />
        </div>
      )}
    </div>
  )
}

/** The agent would like the person's own browser. Nothing opens or takes focus until they say so. */
export function BrowserAsk({ ask, agentName, who, tools, inside, answered, boxRef, onAnswer }: Props): React.JSX.Element {
  return (
    <div
      ref={boxRef}
      className={`easy-guard easy-browser-ask${inside ? ' inside' : ''}`}
      role="alertdialog"
      aria-modal="false"
      aria-label={`Use your ${ask.toolName}?`}
      data-testid="browser-ask"
      data-agent-off=""
      data-agent-pending=""
    >
      <p className="easy-browser-ask-what">
        {who ?? agentName} wants to use your {ask.toolName}: {ask.preview}
        {tools}
      </p>
      {answered ?? (
        <div className="easy-guard-actions">
          <Answers
            apart={false}
            no={
              <button className="easy-guard-deny" onClick={() => onAnswer(false, false)}>
                Stay here
              </button>
            }
            yes={
              <button className="easy-guard-trust" onClick={() => onAnswer(true, false)}>
                Use {ask.toolName}
              </button>
            }
          />
        </div>
      )}
    </div>
  )
}

/** Something only a person can do: a captcha, a login, a two-factor code. Done or Skip, once it is. */
export function HandoffAsk({ ask, inside, answered, boxRef, onAnswer }: Props): React.JSX.Element {
  return (
    <div
      ref={boxRef}
      className={`easy-guard easy-handoff${inside ? ' inside' : ''}`}
      role="alertdialog"
      aria-modal="false"
      aria-label="The agent needs you"
      data-testid="handoff-ask"
    >
      <div className="easy-guard-head">
        <span className="easy-guard-shield" aria-hidden>
          ✋
        </span>
        <strong>{inside ? 'The Conductor needs you' : 'The agent needs you'}</strong>
      </div>
      <p className="easy-handoff-what">{ask.preview}</p>
      {answered ?? (
        <div className="easy-guard-actions">
          <button className="easy-guard-deny" onClick={() => onAnswer(false, false)}>
            Skip
          </button>
          <div className="easy-guard-spacer" />
          {ask.toolName !== 'browser' && (
            <button
              className="easy-guard-once"
              onClick={() => void window.cove.browsersShow(`${ask.workspaceId}::${ask.sessionId}`)}
            >
              Open {ask.toolName}
            </button>
          )}
          <button className="easy-guard-trust" onClick={() => onAnswer(true, false)}>
            Done
          </button>
        </div>
      )}
    </div>
  )
}
