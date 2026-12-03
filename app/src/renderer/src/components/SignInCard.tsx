import { useState } from 'react'
import { SIGN_IN_LABEL, signInExpiredText, type AuthWaitView } from '../../../shared/auth-expired'
import './sign-in-card.css'

/**
 * "<email>'s sign-in expired. Sign in again to continue." with one Sign in button that runs the
 * app's own sign-in for that account (main's `signInAccount`). When it succeeds main sends the
 * refused message again by itself and the card goes (`accounts:auth-wait` null).
 */
export function useSignIn(accountId: string): {
  busy: boolean
  error: string | null
  signIn: () => Promise<void>
} {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const signIn = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const r = await window.cove.accountsSignIn(accountId)
      if (!r.ok && !r.cancelled) setError(r.error || 'Sign-in did not finish. Try again.')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Sign-in did not finish. Try again.')
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, signIn }
}

/** The card above a chat's message box, in place of the CLI's raw error. */
export function SignInCard({ wait }: { wait: AuthWaitView }): React.JSX.Element {
  const { busy, error, signIn } = useSignIn(wait.accountId)
  return (
    <div className="easy-guard sign-in-card" role="alertdialog" aria-modal="false" data-testid="sign-in-card">
      <div className="easy-guard-head">
        <span className="sign-in-card-key" aria-hidden>
          <KeyIcon />
        </span>
        <strong>{signInExpiredText(wait.who)}</strong>
      </div>
      <p className="easy-handoff-what">
        {error ??
          'Your message is saved. It is sent again by itself once you are signed in, in a window of Superagent’s.'}
      </p>
      <div className="easy-guard-actions">
        <div className="easy-guard-spacer" />
        <button
          className="easy-guard-trust"
          data-testid="sign-in-card-button"
          disabled={busy}
          onClick={() => void signIn()}
        >
          {busy ? 'Finish in the sign-in window…' : SIGN_IN_LABEL}
        </button>
      </div>
    </div>
  )
}

/** The same ask on an agent's card in the Conductor: "Needs you: sign in" and the button. */
export function SignInAsk({ wait }: { wait: AuthWaitView }): React.JSX.Element {
  const { busy, error, signIn } = useSignIn(wait.accountId)
  return (
    <div className="sign-in-ask" data-testid="sign-in-ask" onClick={(e) => e.stopPropagation()}>
      <div className="sign-in-ask-q">
        <span className="sign-in-card-key" aria-hidden>
          <KeyIcon />
        </span>
        <span>{error ?? signInExpiredText(wait.who)}</span>
      </div>
      <button
        className="sign-in-ask-btn"
        data-testid="sign-in-ask-button"
        disabled={busy}
        onClick={() => void signIn()}
      >
        {busy ? 'Finish in the window…' : SIGN_IN_LABEL}
      </button>
    </div>
  )
}

function KeyIcon(): React.JSX.Element {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
      <circle cx="5.5" cy="10.5" r="3" stroke="currentColor" strokeWidth="1.5" />
      <path d="M7.7 8.3 13.5 2.5M11.5 4.5l1.8 1.8M10 6l1.3 1.3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  )
}

/** Settings → Agents: the Sign in on an account marked "Sign-in expired". */
export function AccountSignInButton({ accountId }: { accountId: string }): React.JSX.Element {
  const { busy, error, signIn } = useSignIn(accountId)
  return (
    <div className="settings-account-note" data-testid="account-sign-in">
      <span>{error ?? 'Sign in again in Superagent’s window. Chats waiting on it carry on by themselves.'}</span>
      <button className="settings-account-action strong" disabled={busy} onClick={() => void signIn()}>
        {busy ? 'Finish in the window…' : SIGN_IN_LABEL}
      </button>
    </div>
  )
}
