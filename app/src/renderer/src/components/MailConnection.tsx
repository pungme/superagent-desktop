import { useEffect, useState } from 'react'
import { settingMark } from '../lib/settings-index'
import type { MailConnectionStatus } from '../../../shared/mail'

export function MailConnection(): React.JSX.Element {
  const [status, setStatus] = useState<MailConnectionStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    window.cove
      .mailStatus()
      .then((value) => {
        if (active) setStatus(value)
      })
      .catch(() => {
        if (active) setError('Could not check the Mail connection. Try reopening Settings.')
      })
    return () => {
      active = false
    }
  }, [])
  const change = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      const next = await (status?.connected
        ? window.cove.mailDisconnect()
        : window.cove.mailConnect())
      setStatus(next)
      setError(next.error || '')
    } catch {
      setError('Could not update the Mail connection. Please try again.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="mail-connection" {...settingMark('connections.mail')}>
      <div className="mail-connection-heading">
        <span className="mail-connection-icon" aria-hidden="true">
          ✉
        </span>
        <div>
          <strong>Apple Mail</strong>
          <span>{status?.connected ? 'Connected' : status ? 'Not connected' : 'Checking…'}</span>
        </div>
        <button
          className="settings-agent-btn"
          disabled={busy || !status?.supported}
          onClick={() => void change()}
        >
          {busy
            ? status?.connected
              ? 'Disconnecting…'
              : 'Connecting…'
            : status?.connected
              ? 'Disconnect'
              : 'Connect'}
        </button>
      </div>
      <p>
        Lets an agent search and read your mail, write drafts, and send email.
      </p>
      <p className="mail-connection-note">
        Mail is read only when the agent asks for it, and shared with that agent. Nothing is sent
        without you: each email is shown with its recipients and attachments and goes only when you
        approve it.
      </p>
      {status && !status.supported && <p>Apple Mail requires macOS.</p>}
      {status?.connected && (
        <p className="mail-connection-note">
          New chats get the Mail tools. Disconnecting blocks them in every chat.
        </p>
      )}
      {error && (
        <div role="alert" className="onboarding-install-error">
          {error}{' '}
          <button
            className="settings-agent-btn ghost"
            onClick={() => void window.cove.mailPermissions()}
          >
            Open Automation settings
          </button>
        </div>
      )}
    </div>
  )
}
