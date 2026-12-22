import { useEffect, useState } from 'react'
import type { KeyMeta } from '../../../shared/keys'

/**
 * Settings → Logins, the keys: what agents may use by name (main/keys.ts), the commands allowed for
 * good, and Delete. Nothing here shows a key: to change one, delete it and paste a new one when asked.
 */
export function KeysSettings({
  projectName,
  now,
  ago
}: {
  projectName: (id: string) => string
  now: number
  ago: (at: number, now: number) => string
}): React.JSX.Element {
  const [keys, setKeys] = useState<KeyMeta[]>([])
  const [confirm, setConfirm] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    const load = (): void => void window.cove.keysList().then((k) => live && setKeys(k))
    load()
    const off = window.cove.onKeysChanged(load)
    return () => {
      live = false
      off()
    }
  }, [])
  return (
    <div data-testid="keys-settings" data-agent-off="">
      <div className="settings-group-label">Keys</div>
      {keys.length === 0 && (
        <div className="settings-row">
          <div className="settings-label">
            <strong>No keys yet</strong>
            <span>
              When an agent needs an API key or a kubeconfig, a box opens in its chat. What you
              paste there is kept here, encrypted.
            </span>
          </div>
        </div>
      )}
      {keys.map((k) => (
        <div className="settings-row logins-row" key={k.id} data-testid="key-row">
          <div className="settings-label logins-label">
            <strong>
              {k.name}
              {k.shape !== 'one line' && <span className="logins-chip quiet">{k.shape}</span>}
              <span className="logins-chip quiet">{projectName(k.workspaceId)}</span>
            </strong>
            <span className="logins-meta">
              {k.lastUsedAt
                ? `Last used ${ago(k.lastUsedAt, Math.max(now, k.lastUsedAt))} · ${k.useCount} ${k.useCount === 1 ? 'time' : 'times'}`
                : 'Not used yet'}
            </span>
            {k.allowed.map((a) => (
              <span key={a.id} className="logins-meta">
                Always allowed: {a.label}
                <button
                  className="logins-x"
                  title="Ask again for this command"
                  aria-label={`Ask again for ${a.label}`}
                  onClick={() => void window.cove.keysDisallow(k.id, a.id)}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
          <div className="logins-actions">
            {confirm === k.id ? (
              <>
                <button className="settings-agent-btn ghost" onClick={() => setConfirm(null)}>
                  Keep
                </button>
                <button
                  className="settings-agent-btn danger"
                  data-testid="key-delete-confirm"
                  onClick={() => {
                    setConfirm(null)
                    void window.cove.keysRemove(k.id)
                  }}
                >
                  Delete
                </button>
              </>
            ) : (
              <button
                className="settings-agent-btn ghost"
                data-testid="key-delete"
                onClick={() => setConfirm(k.id)}
              >
                Delete
              </button>
            )}
          </div>
        </div>
      ))}
    </div>
  )
}
