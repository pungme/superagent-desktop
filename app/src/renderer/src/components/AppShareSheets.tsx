import { useEffect, useState } from 'react'
import { APP_TOUCHES } from '../../../shared/app-catalog'
import type { ShareCheck } from '../../../main/user-app-share'
import { closeReceived, closeSend, openApp, useUserApps } from '../lib/user-apps'
import { useStore } from '../state'
import { AppTile } from './AppTile'

function Sheet({
  label,
  close,
  children
}: {
  label: string
  close: () => void
  children: React.ReactNode
}): React.JSX.Element {
  const enter = useStore((s) => s.enterOverlay)
  const exit = useStore((s) => s.exitOverlay)
  useEffect(() => {
    enter()
    return exit
  }, [enter, exit])
  return (
    <div className="sc-scrim" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div
        className="sc-modal appsp-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        ref={(el) => {
          if (el && !el.contains(document.activeElement)) el.focus()
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return
          e.stopPropagation()
          close()
        }}
      >
        {children}
      </div>
    </div>
  )
}

const kb = (n: number): string => `${Math.max(1, Math.round(n / 1024)).toLocaleString()} KB`

/** Send an app to one person: what goes, what stays, and what to look at first. */
export function SendAppSheet({ id }: { id: string }): React.JSX.Element | null {
  const app = useUserApps((s) => s.apps.find((a) => a.id === id))
  const [check, setCheck] = useState<ShareCheck | { why: string } | null>(null)
  const [name, setName] = useState(app?.name ?? '')
  const [line, setLine] = useState('')
  const [saved, setSaved] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    void window.cove.userApps.shareCheck(id).then(setCheck)
  }, [id])
  if (!app) return null
  const findings = check && 'findings' in check ? check.findings : []

  const save = async (anyway: boolean): Promise<void> => {
    setBusy(true)
    setError('')
    const r = await window.cove.userApps.shareSave(id, {
      name,
      line,
      seen: anyway ? findings.map((f) => f.what + f.example) : []
    })
    setBusy(false)
    if ('saved' in r) setSaved(r.saved)
    else if ('why' in r) setError(r.why)
    else if ('findings' in r && check && 'findings' in check)
      setCheck({ ...check, findings: r.findings })
  }
  const copy = async (): Promise<void> => {
    setBusy(true)
    setError('')
    const r = await window.cove.userApps.shareCopy(id)
    setBusy(false)
    if (r && 'why' in r) setError(r.why)
    else closeSend()
  }

  return (
    <Sheet label={`Send ${app.name} to someone`} close={closeSend}>
      {saved ? (
        <>
          <h2>Saved</h2>
          <p>
            Send <b>{saved.split(/[/\\]/).pop()}</b> the way you would send any file. They open it
            with Superagent.
          </p>
          <div className="appsp-foot">
            <button className="appsp-bt go" onClick={closeSend}>
              Done
            </button>
          </div>
        </>
      ) : check && 'why' in check ? (
        <>
          <h2>Not ready to send</h2>
          <p>{check.why}</p>
          <div className="appsp-foot">
            <button className="appsp-bt" onClick={closeSend}>
              Close
            </button>
          </div>
        </>
      ) : (
        <>
          <h2>Send {app.name} to someone</h2>
          <p className="appsp-note">
            They get their own copy of the app, to use and change. You save it as a file and send it
            yourself.
          </p>
          {check && check.needsMac && (
            <p data-testid="share-needs-mac">
              <b>This app uses your Mac, so that part will not work for others.</b> What you allowed it is not sent.
            </p>
          )}
          <label>
            Name
            <input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
          </label>
          <label>
            In one line (optional)
            <input value={line} maxLength={120} onChange={(e) => setLine(e.target.value)} />
          </label>
          <h3>Goes out</h3>
          <p>
            The app’s own files, its name and icon. <b>Anything written into those files goes too</b>
            , like a name, an amount or a picture.
          </p>
          {check && (
            <details className="appsp-files">
              <summary>
                {check.files.length} {check.files.length === 1 ? 'file' : 'files'},{' '}
                {kb(check.bytes)}
              </summary>
              {check.files.join(', ')}
            </details>
          )}
          <h3>Stays on this Mac</h3>
          <p>
            The entries Superagent saves beside the app while you use it, the chat that made it, and
            older versions.
          </p>
          <p className="appsp-note" data-testid="share-limits">
            Superagent looks through the files for a few private things, like email addresses and
            amounts. It does not find everything, and it cannot look inside pictures. If your agent
            built your own details into the app, make a copy without them first.
          </p>
          {check && check.skipped.length > 0 && (
            <p className="appsp-note">
              Not sent, because Superagent does not open them: {check.skipped.join(', ')}
            </p>
          )}
          {check && check.dataFiles.length > 0 && (
            <p className="appsp-note">
              It carries data files. Look inside before you send: {check.dataFiles.join(', ')}
            </p>
          )}
          {findings.length > 0 && (
            <div className="appsp-found" data-testid="share-findings">
              <b>Something of yours may be written into this app</b>
              <ul>
                {findings.map((f) => (
                  <li key={f.what + f.example}>
                    {f.what}: <code>{f.example}</code> <small>in {f.file}</small>
                  </li>
                ))}
              </ul>
              <p>
                Your agent can make a second version without your own data in it. {app.name} stays
                as it is, and you look through the new one before you send it.
              </p>
              <div className="appsp-foot">
                <button className="appsp-bt quiet" disabled={busy} onClick={() => void save(true)}>
                  I checked, none of it is private: save
                </button>
                <button className="appsp-bt go" disabled={busy} onClick={() => void copy()}>
                  Make a copy without my data
                </button>
              </div>
            </div>
          )}
          {error && (
            <p className="appsp-error" role="alert">
              {error}
            </p>
          )}
          <div className="appsp-foot">
            <button className="appsp-bt quiet" onClick={closeSend}>
              Cancel
            </button>
            {!findings.length && (
              <button
                className="appsp-bt"
                disabled={busy || !check}
                onClick={() => void copy()}
              >
                Make a copy without my data
              </button>
            )}
            {!findings.length && (
              <button
                className="appsp-bt go"
                disabled={busy || !check}
                onClick={() => void save(false)}
              >
                Save as a file…
              </button>
            )}
          </div>
        </>
      )}
    </Sheet>
  )
}

/** A file somebody sent: nothing of it runs or is kept until Add. */
export function ReceivedAppSheet(): React.JSX.Element | null {
  const got = useUserApps((s) => s.received)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (!got) return null
  if ('why' in got)
    return (
      <Sheet label="This app cannot be opened" close={closeReceived}>
        <h2>This app cannot be opened</h2>
        <p>{got.why}</p>
        <div className="appsp-foot">
          <button className="appsp-bt" onClick={closeReceived}>
            Close
          </button>
        </div>
      </Sheet>
    )
  const add = async (): Promise<void> => {
    setBusy(true)
    setError('')
    const made = await window.cove.userApps.fileAdd(got.token)
    setBusy(false)
    // Still open, with the same file: Add tries again.
    if (made && 'why' in made) return setError(made.why)
    closeReceived()
    if (!made) return
    openApp(made.id)
  }
  return (
    <Sheet label={`Add ${got.name}?`} close={closeReceived}>
      <div className="appsp-head">
        <AppTile app={got} size={48} />
        <div>
          <h2>{got.name}</h2>
          <p className="appsp-note">{got.line || 'An app somebody sent you'}</p>
        </div>
      </div>
      <p>
        <b>Someone else made this, and Superagent has not checked it.</b> Add it only if you know
        who sent it, and never type a password into it.
      </p>
      <h3>What it can touch</h3>
      <p>{APP_TOUCHES}</p>
      <h3>If you ask your agent to change it</h3>
      <p>
        Your agent can only read and change this app’s own files: no commands, no internet, nothing
        else of yours. It needs Claude.
      </p>
      {error && (
        <p className="appsp-error" role="alert">
          {error}
        </p>
      )}
      <div className="appsp-foot">
        <button className="appsp-bt quiet" onClick={closeReceived}>
          Cancel
        </button>
        <button className="appsp-bt go" disabled={busy} onClick={() => void add()}>
          Add
        </button>
      </div>
    </Sheet>
  )
}
