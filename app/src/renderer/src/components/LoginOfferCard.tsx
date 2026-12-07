import { useState } from 'react'
import type { LoginOffer } from '../../../preload'
import '../assets/logins.css'

/**
 * "Save this login?": the person signed in by hand in this chat's browser. The
 * password never comes to the window: main holds it until this is answered.
 */
export function LoginOfferCard({
  offer,
  onDone
}: {
  offer: LoginOffer
  onDone: () => void
}): React.JSX.Element {
  const [scope, setScope] = useState<'project' | 'global'>('project')
  const [busy, setBusy] = useState(false)
  const answer = async (action: 'save' | 'never' | 'dismiss'): Promise<void> => {
    setBusy(true)
    await window.cove.loginOfferAnswer(offer.offerId, action, scope).catch(() => false)
    onDone()
  }
  return (
    <div
      className="easy-guard login-offer"
      role="dialog"
      aria-label="Save this login?"
      data-testid="login-offer"
    >
      <div className="easy-guard-head">
        <span className="easy-guard-shield" aria-hidden>
          🔑
        </span>
        <strong>
          {offer.update ? 'Update the saved password for ' : 'Save this login for '}
          {offer.site}?
        </strong>
      </div>
      <p className="easy-guard-why">
        {offer.username ? <span className="login-offer-user">{offer.username}</span> : null}
        {offer.username ? ' · ' : ''}
        Kept in your Mac’s Keychain. Agents can then sign in with it without ever seeing the
        password.
      </p>
      <div className="easy-guard-actions">
        <button className="easy-guard-deny" disabled={busy} onClick={() => void answer('never')}>
          Never for this site
        </button>
        <div className="easy-guard-spacer" />
        {!offer.update && (
          <select
            className="login-offer-scope"
            value={scope}
            aria-label="Who may use it"
            onChange={(e) => setScope(e.target.value as 'project' | 'global')}
          >
            <option value="project">This project</option>
            <option value="global">All projects</option>
          </select>
        )}
        <button className="easy-guard-once" disabled={busy} onClick={() => void answer('dismiss')}>
          Not now
        </button>
        <button
          className="easy-guard-trust"
          disabled={busy}
          data-testid="login-offer-save"
          onClick={() => void answer('save')}
        >
          {offer.update ? 'Update' : 'Save'}
        </button>
      </div>
    </div>
  )
}
