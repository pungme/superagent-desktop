import { useCallback, useEffect, useState } from 'react'
import { settingMark } from '../lib/settings-index'
import { SettingIcon } from './SettingRow'
import type { RemoteEnv, RemoteProbe } from '../../../preload'
import '../assets/cloud-env.css'

/**
 * Settings → Cloud: machines an agent can run on instead of this Mac, over SSH. The agent lives in
 * tmux there, so it keeps working when this Mac sleeps or the link drops, and is picked up again
 * on return. Nothing secret is entered here: ssh uses the Mac's own keys (ssh-agent).
 */
interface Draft {
  name: string
  host: string
  port: string
  cwd: string
}
const blank: Draft = { name: '', host: '', port: '', cwd: '' }

export function CloudEnvSettings(): React.JSX.Element {
  const [envs, setEnvs] = useState<RemoteEnv[]>([])
  const [defaultId, setDefaultId] = useState<string | null>(null)
  const [draft, setDraftRaw] = useState<Draft | null>(null)
  const [error, setError] = useState('')
  // Typing again clears the last refusal, so a corrected form does not still say it is wrong.
  const setDraft = (d: Draft | null): void => {
    setError('')
    setDraftRaw(d)
  }
  const [probe, setProbe] = useState<Record<string, RemoteProbe | 'testing'>>({})
  const [confirm, setConfirm] = useState<string | null>(null)

  const load = useCallback(async () => {
    const s = await window.cove.cloudEnvList()
    setEnvs(s.envs)
    setDefaultId(s.defaultId)
  }, [])
  useEffect(() => {
    void load()
    return window.cove.onCloudEnvsChanged(() => void load())
  }, [load])

  const add = async (): Promise<void> => {
    if (!draft) return
    const r = await window.cove.cloudEnvAdd({
      name: draft.name,
      host: draft.host,
      cwd: draft.cwd || undefined,
      port: draft.port ? Number(draft.port) : undefined
    })
    if (!r.ok) return setError(r.why)
    setError('')
    setDraft(null)
    void test(r.env.id)
  }
  const test = async (id: string): Promise<void> => {
    setProbe((p) => ({ ...p, [id]: 'testing' }))
    const r = await window.cove.cloudEnvTest(id)
    setProbe((p) => ({ ...p, [id]: r }))
  }

  return (
    <div className="cloudenv" data-testid="cloudenv-settings">
      <p className="settings-group-note cloudenv-intro">
        The agent runs on the server inside tmux, so a dropped connection or a sleeping Mac does not
        stop it: you reconnect and it carries on. Superagent connects with the SSH keys already on
        this Mac and stores only the host name: never a password or a key.
      </p>

      <div className="settings-group-label cloudenv-head" {...settingMark('cloud.environments')}>
        <span>Environments</span>
        {!draft && (
          <button
            className="settings-agent-btn"
            data-testid="cloudenv-add"
            onClick={() => {
              setError('')
              setDraft(blank)
            }}
          >
            Add environment
          </button>
        )}
      </div>

      {draft && (
        <div className="settings-row stacked cloudenv-form" data-testid="cloudenv-form">
          <div className="cloudenv-grid">
            <label>
              <span>Name</span>
              <input
                autoFocus
                value={draft.name}
                placeholder="Hetzner box"
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </label>
            <label>
              <span>SSH host</span>
              <input
                value={draft.host}
                placeholder="root@203.0.113.7 or an alias from ~/.ssh/config"
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => setDraft({ ...draft, host: e.target.value })}
              />
            </label>
            <label>
              <span>Port (optional)</span>
              <input
                value={draft.port}
                inputMode="numeric"
                placeholder="22"
                onChange={(e) => setDraft({ ...draft, port: e.target.value.replace(/\D/g, '') })}
              />
            </label>
            <label>
              <span>Folder on the server</span>
              <input
                value={draft.cwd}
                placeholder="/srv/projects/app"
                spellCheck={false}
                onChange={(e) => setDraft({ ...draft, cwd: e.target.value })}
              />
              <em>The agent works here. Clone your project there first.</em>
            </label>
          </div>
          {error && (
            <p className="cloudenv-error" data-testid="cloudenv-error">
              {error}
            </p>
          )}
          <div className="cloudenv-form-actions">
            <button className="settings-agent-btn ghost" onClick={() => setDraft(null)}>
              Cancel
            </button>
            <button className="settings-agent-btn" data-testid="cloudenv-save" onClick={() => void add()}>
              Add and test
            </button>
          </div>
        </div>
      )}

      {!envs.length && !draft && (
        <div className="settings-row" data-testid="cloudenv-empty">
          <div className="settings-label">
            <SettingIcon name="server" />
            <strong>No environments yet</strong>
            <span>Add a server you can already reach with ssh, such as a Hetzner VPS.</span>
          </div>
        </div>
      )}

      {envs.map((e) => {
        const p = probe[e.id]
        const isDefault = defaultId === e.id
        return (
          <div className="settings-row cloudenv-row" key={e.id} data-testid="cloudenv-row">
            <div className="cloudenv-icon" aria-hidden>
              <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="4" width="14" height="5" rx="1.5" />
                <rect x="3" y="11" width="14" height="5" rx="1.5" />
                <path d="M6 6.5h.01M6 13.5h.01" />
              </svg>
            </div>
            <div className="settings-label cloudenv-label">
              <strong>
                {e.name}
                {isDefault && <span className="cloudenv-chip">New chats run here</span>}
              </strong>
              <span>
                {e.host}
                {e.port ? `:${e.port}` : ''}
                {e.cwd ? ` · ${e.cwd}` : ''}
              </span>
              {p && (
                <span
                  className={`cloudenv-status ${p === 'testing' ? '' : p.ok ? 'ok' : 'bad'}`}
                  data-testid="cloudenv-status"
                >
                  {p === 'testing' ? 'Connecting…' : p.line}
                </span>
              )}
            </div>
            <div className="cloudenv-actions">
              {confirm === e.id ? (
                <>
                  <button className="settings-agent-btn ghost" onClick={() => setConfirm(null)}>
                    Keep
                  </button>
                  <button
                    className="settings-agent-btn danger"
                    onClick={() => {
                      setConfirm(null)
                      void window.cove.cloudEnvRemove(e.id)
                    }}
                  >
                    Remove
                  </button>
                </>
              ) : (
                <>
                  <button className="settings-agent-btn ghost" onClick={() => void test(e.id)}>
                    Test connection
                  </button>
                  <button
                    className="settings-agent-btn ghost"
                    data-testid="cloudenv-default"
                    onClick={() => void window.cove.cloudEnvSetDefault(isDefault ? null : e.id)}
                  >
                    {isDefault ? 'Stop using for new chats' : 'Run new chats here'}
                  </button>
                  <button className="settings-agent-btn ghost" onClick={() => setConfirm(e.id)}>
                    Remove
                  </button>
                </>
              )}
            </div>
          </div>
        )
      })}

      <div className="settings-group-label">What to know</div>
      <p className="settings-group-note">
        Needs <code>tmux</code> and Claude Code installed and signed in on the server: sign in there
        yourself, Superagent never copies your login. A chat keeps the machine it started on. For
        now an agent on a server has no Superagent browser or tools, and the Conductor’s own chat
        always runs here on the Mac.
      </p>
    </div>
  )
}
