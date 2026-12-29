import { useCallback, useEffect, useMemo, useState } from 'react'
import { settingMark } from '../lib/settings-index'
import { SettingIcon } from './SettingRow'
import type { LoginMeta } from '../../../preload'
import { KeysSettings } from './KeysSettings'
import { newLoginSite, setLoginFormTouched, setNewLoginSite } from '../lib/new-login-site'
import '../assets/logins.css'
import { LoginProjectPicker, type LoginProject } from './LoginProjectPicker'

/**
 * Settings → Logins: the sign-ins agents may use without seeing them. Add, edit,
 * delete; where each may be used (every project, or chosen ones); which projects
 * said "Always"; when it was last used. A password goes in and never comes back
 * out to the window: to change one, type a new one.
 */

interface Draft {
  id?: string
  name: string
  sites: string
  username: string
  password: string
  totp: string
  /** On an edit: the saved 2FA key is to be removed. */
  dropTotp: boolean
  everywhere: boolean
  projects: string[]
}

const blank = (project?: string | null): Draft => ({
  name: '',
  sites: '',
  username: '',
  password: '',
  totp: '',
  dropTotp: false,
  everywhere: !project,
  projects: project ? [project] : []
})

function ago(at: number, now: number): string {
  const min = Math.round((now - at) / 60_000)
  if (min < 1) return 'just now'
  if (min < 60) return `${min} min ago`
  const h = Math.round(min / 60)
  if (h < 48) return `${h} h ago`
  return `${Math.round(h / 24)} days ago`
}

const host = (o: string): string => {
  try {
    return new URL(o).host
  } catch {
    return o
  }
}

/** The website of a browser project, '' for a blank tab. */
const site = (url: string | null): string => {
  try {
    return url ? new URL(url).host : ''
  } catch {
    return ''
  }
}

export function LoginsSettings({
  activeWorkspaceId
}: {
  activeWorkspaceId?: string | null
}): React.JSX.Element {
  const [ready, setReady] = useState(true)
  const [guard, setGuard] = useState<{ guarded: boolean; rolledBackAt: number | null }>({
    guarded: true,
    rolledBackAt: null
  })
  const [logins, setLogins] = useState<LoginMeta[] | null>(null)
  const [neverSave, setNeverSave] = useState<string[]>([])
  const [projects, setProjects] = useState<LoginProject[]>([])
  const [error, setError] = useState('')
  // Opened from a sign-in page with nothing saved: the form is there, for that site.
  const [draft, setDraft] = useState<Draft | null>(() => {
    const at = newLoginSite()
    return at ? { ...blank(activeWorkspaceId), name: host(at), sites: at } : null
  })
  useEffect(() => setNewLoginSite(null), [])
  // The form as it was opened, to tell a half-filled one (Escape must not throw it away).
  const [opened, setOpened] = useState(draft)
  const open = (d: Draft): void => {
    setError('')
    setOpened(d)
    setDraft(d)
  }
  const touched = !!draft && JSON.stringify(draft) !== JSON.stringify(opened)
  useEffect(() => {
    setLoginFormTouched(touched)
    return () => setLoginFormTouched(false)
  }, [touched])
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  // "Last used 3 min ago" is measured from when the list was read.
  const [now, setNow] = useState(0)

  const load = useCallback(async () => {
    const [r, tree] = await Promise.all([window.cove.loginsList(), window.cove.storeTree()])
    setReady(r.ready)
    setGuard(r.guard)
    setLogins(r.logins)
    setNeverSave(r.neverSave)
    setProjects(
      tree
        .flatMap((g) => g.workspaces)
        .map((w) => ({
          id: w.id,
          name: w.name,
          // A browser project's folder is an id in the app's own data: its website says more.
          path: w.kind === 'browser' ? site(w.browserUrl) : w.path
        }))
    )
    setNow(Date.now())
  }, [])
  useEffect(() => {
    const first = setTimeout(() => void load(), 0)
    const off = window.cove.onLoginsChanged(() => void load())
    return () => {
      clearTimeout(first)
      off()
    }
  }, [load])

  const projectName = useMemo(() => {
    const m = new Map(projects.map((p) => [p.id, p.name]))
    return (id: string): string => m.get(id) ?? 'a removed project'
  }, [projects])

  const edit = (l: LoginMeta): void =>
    open({
      id: l.id,
      name: l.name,
      sites: l.origins.join('\n'),
      username: l.username,
      password: '',
      totp: '',
      dropTotp: false,
      everywhere: l.scope === 'global',
      projects: l.scope === 'global' ? [] : l.scope
    })

  const save = async (): Promise<void> => {
    if (!draft) return
    setError('')
    const r = await window.cove.loginsSave({
      ...(draft.id ? { id: draft.id } : {}),
      name: draft.name,
      origins: draft.sites
        .split(/[\n,]+/)
        .map((s) => s.trim())
        .filter(Boolean),
      username: draft.username,
      ...(draft.password ? { password: draft.password } : {}),
      ...(draft.dropTotp ? { totp: '' } : draft.totp ? { totp: draft.totp } : {}),
      scope: draft.everywhere ? 'global' : draft.projects
    })
    if (!r.ok) return setError(r.error)
    setDraft(null)
  }

  const editing = draft ? logins?.find((l) => l.id === draft.id) : undefined

  return (
    <div className="logins" data-testid="logins-settings">
      <p className="settings-group-note logins-intro">
        Superagent fills the page itself; the agent only hears whether it worked. Kept in your
        Keychain, never in chats, logs or your phone. The first use in a project asks you.
      </p>

      {ready && guard.rolledBackAt !== null && (
        <div className="settings-row" data-testid="logins-rolled-back">
          <div className="settings-label">
            <SettingIcon name="history" />
            <strong>An older copy of your saved logins was put back</strong>
            <span>
              Something replaced the logins file with an earlier version. Your logins are kept, but
              every “Always” was taken back: agents ask you again before using one.
            </span>
          </div>
        </div>
      )}
      {ready && !guard.guarded && (
        <div className="settings-row" data-testid="logins-unguarded">
          <div className="settings-label">
            <SettingIcon name="shield" />
            <strong>Agents ask every time</strong>
            <span>
              Superagent can’t keep its check in the Keychain on this Mac, so it can’t tell an older
              copy of the logins file from the real one. “Always for this project” is not used until
              it can.
            </span>
          </div>
        </div>
      )}
      {!ready && (
        <div className="settings-row">
          <div className="settings-label">
            <SettingIcon name="key" />
            <strong>The Keychain key isn’t available yet</strong>
            <span>Saved logins open once macOS unlocks it.</span>
          </div>
        </div>
      )}

      <div className="settings-group-label logins-head" {...settingMark('logins.saved')}>
        <span>Saved logins</span>
        {!draft && ready && (
          <button
            className="settings-agent-btn"
            data-testid="logins-add"
            onClick={() => open(blank(activeWorkspaceId))}
          >
            Add login
          </button>
        )}
      </div>

      {draft && (
        <div className="settings-row stacked logins-form" data-testid="logins-form">
          <div className="logins-grid">
            <label>
              <span>Name</span>
              <input
                autoFocus
                value={draft.name}
                placeholder="GitHub (work)"
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </label>
            <label>
              <span>Website</span>
              <textarea
                rows={Math.max(1, draft.sites.split('\n').length)}
                value={draft.sites}
                placeholder="github.com"
                onChange={(e) => setDraft({ ...draft, sites: e.target.value })}
              />
              <em>Filled only on exactly these sites (https). One per line.</em>
            </label>
            <label>
              <span>User name or email</span>
              <input
                value={draft.username}
                autoComplete="off"
                onChange={(e) => setDraft({ ...draft, username: e.target.value })}
              />
            </label>
            <label>
              <span>Password</span>
              <input
                type="password"
                autoComplete="new-password"
                value={draft.password}
                placeholder={draft.id ? 'Unchanged' : ''}
                onChange={(e) => setDraft({ ...draft, password: e.target.value })}
              />
            </label>
            <label>
              <span>2FA setup key (optional)</span>
              <input
                type="password"
                autoComplete="off"
                value={draft.totp}
                disabled={draft.dropTotp}
                placeholder={
                  editing?.hasTotp
                    ? 'Saved · type a new one to replace it'
                    : 'Base32 key or otpauth:// address'
                }
                onChange={(e) => setDraft({ ...draft, totp: e.target.value })}
              />
              {editing?.hasTotp && (
                <em>
                  <label className="logins-check">
                    <input
                      type="checkbox"
                      checked={draft.dropTotp}
                      onChange={(e) => setDraft({ ...draft, dropTotp: e.target.checked, totp: '' })}
                    />
                    Remove the saved 2FA key
                  </label>
                </em>
              )}
            </label>
            <div className="logins-scope">
              <span>Who may use it</span>
              <div className="logins-scope-choice" role="radiogroup">
                <label className="logins-check">
                  <input
                    type="radio"
                    checked={draft.everywhere}
                    onChange={() => setDraft({ ...draft, everywhere: true })}
                  />
                  Agents in every project
                </label>
                <label className="logins-check">
                  <input
                    type="radio"
                    checked={!draft.everywhere}
                    onChange={() => setDraft({ ...draft, everywhere: false })}
                  />
                  Only these projects
                </label>
              </div>
              {!draft.everywhere && (
                <LoginProjectPicker
                  projects={projects}
                  selected={draft.projects}
                  onChange={(ids) => setDraft({ ...draft, projects: ids })}
                />
              )}
            </div>
          </div>
          {error && (
            <p className="settings-row-error" role="alert">
              {error}
            </p>
          )}
          <div className="logins-form-actions">
            <button className="settings-agent-btn ghost" onClick={() => setDraft(null)}>
              Cancel
            </button>
            <button
              className="settings-agent-btn"
              data-testid="logins-save"
              onClick={() => void save()}
            >
              {draft.id ? 'Save changes' : 'Save login'}
            </button>
          </div>
        </div>
      )}

      {logins && logins.length === 0 && !draft && ready && (
        <div className="settings-row">
          <div className="settings-label">
            <SettingIcon name="key" />
            <strong>No saved logins yet</strong>
            <span>
              Add one here, or sign in by hand in a chat’s browser and accept the offer to save it.
            </span>
          </div>
        </div>
      )}

      {(logins ?? []).map((l) => (
        <div className="settings-row logins-row" key={l.id} data-testid="login-row">
          <div className="logins-icon" aria-hidden>
            {l.name.trim().charAt(0).toUpperCase() || '🔑'}
          </div>
          <div className="settings-label logins-label">
            <strong>
              {l.name}
              {l.hasTotp && <span className="logins-chip">2FA</span>}
              {l.onDisk && <span className="logins-chip warn">Change this password</span>}
              <span className="logins-chip quiet">
                {l.scope === 'global'
                  ? 'All projects'
                  : l.scope.length === 1
                    ? projectName(l.scope[0])
                    : `${l.scope.length} projects`}
              </span>
            </strong>
            <span>
              {l.origins.map(host).join(', ')}
              {l.username ? ` · ${l.username}` : ''}
            </span>
            {l.onDisk && (
              <span className="logins-warn" data-testid="login-on-disk">
                {l.onDisk.site} kept this password in its own storage, and a copy reached the
                browser’s files on disk ({ago(l.onDisk.at, now)}). Superagent can’t wipe it from
                there safely: change the password, then save the new one here.
              </span>
            )}
            <span className="logins-meta">
              {l.lastUsedAt
                ? `Last used ${ago(l.lastUsedAt, now)}${l.lastUsedIn ? ` in ${projectName(l.lastUsedIn)}` : ''} · ${l.useCount} ${l.useCount === 1 ? 'time' : 'times'}`
                : 'Not used yet'}
              {l.allowedIn.length > 0 && (
                <>
                  {' · Always allowed in '}
                  {l.allowedIn.map((p, i) => (
                    <span key={p} className="logins-allowed">
                      {i > 0 ? ', ' : ''}
                      {projectName(p)}
                      <button
                        className="logins-x"
                        title={`Ask again in ${projectName(p)}`}
                        aria-label={`Ask again in ${projectName(p)}`}
                        onClick={() => void window.cove.loginsDisallow(l.id, p)}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </>
              )}
            </span>
          </div>
          <div className="logins-actions">
            {confirmDelete === l.id ? (
              <>
                <button className="settings-agent-btn ghost" onClick={() => setConfirmDelete(null)}>
                  Keep
                </button>
                <button
                  className="settings-agent-btn danger"
                  data-testid="login-delete-confirm"
                  onClick={() => {
                    setConfirmDelete(null)
                    void window.cove.loginsRemove(l.id)
                  }}
                >
                  Delete
                </button>
              </>
            ) : (
              <>
                <button className="settings-agent-btn ghost" onClick={() => edit(l)}>
                  Edit
                </button>
                <button
                  className="settings-agent-btn ghost"
                  data-testid="login-delete"
                  onClick={() => setConfirmDelete(l.id)}
                >
                  Delete
                </button>
              </>
            )}
          </div>
        </div>
      ))}

      {neverSave.length > 0 && (
        <>
          <div className="settings-group-label" {...settingMark('logins.never')}>
            Never offered to save
          </div>
          {neverSave.map((o) => (
            <div className="settings-row" key={o}>
              <div className="settings-label">
                <SettingIcon name="ban" />
                <strong>{host(o)}</strong>
              </div>
              <button
                className="settings-agent-btn ghost"
                onClick={() => void window.cove.loginsNever(o, false)}
              >
                Offer again
              </button>
            </div>
          ))}
        </>
      )}

      <KeysSettings projectName={projectName} now={now} ago={ago} />

      <div className="settings-group-label">What stays yours</div>
      <p className="settings-group-note">
        Passkeys, captchas, texted or emailed codes and payment details are never filled: the agent
        hands those to you. A login is never filled on another site, without https, or in a frame
        from elsewhere. In the browser, click a sign-in field to fill one yourself.
      </p>
    </div>
  )
}
