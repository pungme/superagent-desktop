import { useCallback, useEffect, useState } from 'react'
import { settingMark } from '../lib/settings-index'
import {
  CLOUD_BIN,
  CLOUD_NAME,
  CLOUD_PROVIDERS,
  CLOUD_SCOPE_LABEL,
  type CloudChoice,
  type CloudInstallRoute,
  type CloudProvider,
  type CloudState
} from '../../../shared/cloud-cli'

const MONOGRAM: Record<CloudProvider, string> = { aws: 'aws', gcloud: 'G', azure: 'Az' }

type Busy = 'check' | 'install' | 'sign-in' | 'sign-out' | 'switch' | null

/**
 * The AWS, Google Cloud and Azure command-line tools, beside the agents and Mail:
 * what is installed, who each is signed in as, and the controls to install, sign
 * in, switch and sign out. Sign-in is the CLI's own flow (a browser or a terminal
 * it opens): nothing secret is typed or shown here.
 */
export function CloudConnections(): React.JSX.Element {
  const [states, setStates] = useState<CloudState[] | null>(null)
  const [slow, setSlow] = useState(false)
  // A slow probe must not leave "Checking…" on every row: after 6 s it reads "Not checked yet"
  // and the answer still fills in when it comes.
  useEffect(() => {
    if (states) return
    const t = setTimeout(() => setSlow(true), 6_000)
    return () => clearTimeout(t)
  }, [states])
  const refresh = useCallback(async (): Promise<void> => {
    try {
      setStates(await window.cove.cloudStatus())
    } catch {
      setStates([])
    }
  }, [])
  useEffect(() => {
    let active = true
    window.cove
      .cloudStatus()
      .then((v) => active && setStates(v))
      .catch(() => active && setStates([]))
    return () => {
      active = false
    }
  }, [])
  return (
    <div
      className="cloud-connections"
      data-testid="cloud-connections"
      {...settingMark('connections.cloud')}
    >
      <div className="cloud-heading">
        <strong>Cloud command-line tools</strong>
        <button className="settings-agent-btn ghost" onClick={() => void refresh()}>
          Check again
        </button>
      </div>
      <p className="cloud-note">
        Agents can use the cloud tools you are signed in to. They see the active account and
        project, never the keys, and ask before deleting, paid resources, access changes or deploys.
      </p>
      {CLOUD_PROVIDERS.map((p) => (
        <CloudRow
          key={p}
          provider={p}
          state={states?.find((s) => s.provider === p) ?? null}
          onChanged={refresh}
          slow={slow}
        />
      ))}
    </div>
  )
}

function CloudRow({
  provider,
  state,
  onChanged,
  slow
}: {
  provider: CloudProvider
  state: CloudState | null
  onChanged: () => Promise<void>
  slow?: boolean
}): React.JSX.Element {
  const [busy, setBusy] = useState<Busy>(null)
  const [error, setError] = useState('')
  const [routes, setRoutes] = useState<CloudInstallRoute[] | null>(null)
  const [choices, setChoices] = useState<CloudChoice[] | null>(null)
  const [info, setInfo] = useState('')

  const act = async (
    what: Exclude<Busy, null>,
    fn: () => Promise<{ ok: boolean; error?: string; terminal?: boolean }>
  ): Promise<void> => {
    setBusy(what)
    setError('')
    setInfo('')
    try {
      const r = await fn()
      if (!r.ok) setError(r.error || 'That did not work. Try again.')
      else if (r.terminal)
        setInfo('A terminal opened with the AWS guided setup. Finish it there, then Check again.')
      await onChanged()
    } catch {
      setError('That did not work. Try again.')
    } finally {
      setBusy(null)
    }
  }

  const name = CLOUD_NAME[provider]
  const label = CLOUD_SCOPE_LABEL[provider]
  const status = !state
    ? slow
      ? 'Not checked yet'
      : 'Checking…'
    : !state.installed
      ? 'Not installed'
      : state.issue && !state.signedIn
        ? state.issue
        : state.signedIn
          ? `Signed in as ${state.account ?? 'your account'}`
          : 'Installed · signed out'
  const version =
    state?.installed && state.version ? ` · ${CLOUD_BIN[provider]} ${state.version}` : ''

  return (
    <div className={`cloud-row ${state?.signedIn ? 'ok' : ''}`} data-provider={provider}>
      <span className="cloud-logo" aria-hidden="true">
        {MONOGRAM[provider]}
      </span>
      <div className="cloud-text">
        <span className="cloud-name">{name}</span>
        <span className="cloud-status" data-testid={`cloud-status-${provider}`}>
          {busy === 'sign-in'
            ? 'Finish signing in in your browser…'
            : busy === 'install'
              ? 'Installing…'
              : status}
          {busy ? '' : version}
        </span>
        {state?.signedIn && (
          <span className="cloud-scope">
            {label}:{' '}
            {choices ? (
              <select
                className="cloud-select"
                aria-label={`${name} ${label.toLowerCase()}`}
                value={state.scopeId ?? ''}
                disabled={busy === 'switch'}
                onChange={(e) => {
                  setChoices(null)
                  void act('switch', () => window.cove.cloudSwitch(provider, e.target.value))
                }}
              >
                {!choices.some((c) => c.id === state.scopeId) && (
                  <option value={state.scopeId ?? ''}>{state.scope ?? 'None set'}</option>
                )}
                {choices.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            ) : (
              <>
                <b>{state.scope ?? 'none set'}</b>{' '}
                <button
                  className="cloud-link"
                  onClick={() => {
                    setBusy('check')
                    void window.cove
                      .cloudChoices(provider)
                      .then((c) => setChoices(c))
                      .finally(() => setBusy(null))
                  }}
                >
                  {busy === 'check' ? 'Loading…' : 'Switch'}
                </button>
              </>
            )}
          </span>
        )}
      </div>
      <div className="cloud-actions">
        {state && !state.installed && !routes && (
          <button
            className="settings-agent-btn"
            disabled={!!busy}
            onClick={() => void window.cove.cloudInstallRoutes(provider).then(setRoutes)}
          >
            Install
          </button>
        )}
        {state?.installed && !state.signedIn && (
          <button
            className="settings-agent-btn"
            disabled={!!busy}
            onClick={() => void act('sign-in', () => window.cove.cloudSignIn(provider))}
          >
            {busy === 'sign-in' ? 'Waiting…' : 'Sign in'}
          </button>
        )}
        {state?.signedIn && (
          <button
            className="settings-agent-btn ghost"
            disabled={!!busy}
            onClick={() => void act('sign-out', () => window.cove.cloudSignOut(provider))}
          >
            Sign out
          </button>
        )}
      </div>
      {routes && (
        <div className="cloud-confirm" role="group" aria-label={`Install ${name}`}>
          {routes.map((r) => (
            <div key={r.kind} className="cloud-route">
              <span>
                {r.label}
                {r.command && <code>{r.command}</code>}
              </span>
              <button
                className="settings-agent-btn"
                disabled={!!busy}
                onClick={() => {
                  setRoutes(null)
                  void act('install', () => window.cove.cloudInstall(provider, r.kind))
                }}
              >
                {r.kind === 'page' ? 'Open' : 'Run'}
              </button>
            </div>
          ))}
          <button className="cloud-link" onClick={() => setRoutes(null)}>
            Cancel
          </button>
        </div>
      )}
      {info && <div className="cloud-info">{info}</div>}
      {error && (
        <div role="alert" className="cloud-error">
          {error}
        </div>
      )}
    </div>
  )
}
