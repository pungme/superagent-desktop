import { useEffect, useState } from 'react'
import { settingMark } from '../lib/settings-index'
import { SettingIcon } from './SettingRow'
import type { KeyMeta } from '../../../shared/keys'

/**
 * Settings → Logins, the keys: what agents may use by name (main/keys.ts), the commands always allowed, and Delete. Nothing here shows a key: to change one, delete it and paste a new one when asked.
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
  /** The key whose "Remove" could not be written. */
  const [unsaved, setUnsaved] = useState<string | null>(null)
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
      <div className="settings-group-label" {...settingMark('logins.keys')}>
        Keys
      </div>
      {keys.length === 0 && (
        <div className="settings-row">
          <div className="settings-label">
            <SettingIcon name="key" />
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
            <SettingIcon name="key" />
            <strong>
              {k.name}
              {k.shape !== 'one line' && <span className="logins-chip quiet">{k.shape}</span>}
              {(k.own ?? [k.workspaceId]).map((w) => (
                <span className="logins-chip quiet" key={w}>
                  {projectName(w)}
                </span>
              ))}
            </strong>
            <span className="logins-meta">
              {k.own
                ? 'Reads build status for the Builds page. Agents can’t use it.'
                : k.lastUsedAt
                ? `Last used ${ago(k.lastUsedAt, Math.max(now, k.lastUsedAt))} · ${k.useCount} ${k.useCount === 1 ? 'time' : 'times'}`
                : 'Not used yet'}
            </span>
            {k.allowed?.map((a) => (
              <span className="logins-meta key-allowed" key={a.id} data-testid="key-allowed">
                {a.wide
                  ? 'Always allowed for every agent in this project, also when its code or files change:'
                  : 'Always allowed for every agent in this project, until its code or files change:'}
                <code>{a.label}</code>
                <button
                  className="logins-x"
                  title="Superagent asks you again before this command gets the key"
                  aria-label={`Remove Always allow for ${a.label}`}
                  onClick={() => {
                    setUnsaved(null)
                    window.cove.keysDisallow(k.id, a.id).catch(() => setUnsaved(k.id))
                  }}
                >
                  Remove
                </button>
              </span>
            ))}
            {k.hours?.map((h) => (
              <span className="logins-meta key-allowed" key={h.id} data-testid="key-hour">
                Allowed until {new Date(h.until).toLocaleTimeString([], { timeStyle: 'short' })}, only in{' '}
                {h.chat ? `“${h.chat}”` : 'one untitled conversation'}, also when its code or files change:
                <code>{h.label}</code>
                <button
                  className="logins-x"
                  title="Superagent asks you again before this command gets the key"
                  aria-label={`Remove Allow for 1 hour for ${h.label}`}
                  onClick={() => void window.cove.keysEndHour(h.id)}
                >
                  Remove
                </button>
              </span>
            ))}
            {unsaved === k.id && (
              <span className="key-unsaved" role="alert" data-testid="key-unsaved">
                That could not be saved. It asks until Superagent restarts; press Remove once
                more to keep it that way.
              </span>
            )}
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
