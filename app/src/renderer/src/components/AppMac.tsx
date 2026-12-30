import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { MacAsk, MacAskFile, MacAskHelper, MacConnected, MacEvent, MacView } from '../../../shared/user-app-mac'
import type { UserApp } from '../../../shared/user-apps'
import { useUserApps } from '../lib/user-apps'
import { settingMark } from '../lib/settings-index'
import { useStore } from '../state'
import { AppTile } from './AppTile'
import './app-mac.css'

/**
 * What an app may use of this Mac, in Superagent's own window: the question (MacAskSheet), the button
 * above the app with what it did (MacButton), and the list in Settings (AppConnections). Every word
 * here is Superagent's; the app's own sentence is only ever a quote. Main puts the question and takes
 * the answer (main/user-app-mac.ts); an agent that works the Mac cannot press it (lib/agent-guard.ts).
 */
const mac = (): typeof window.cove.userApps.mac => window.cove.userApps.mac

/** The page is a native view above all HTML: held back while something of ours lies over it. */
function useOverApps(): void {
  const enter = useStore((s) => s.enterOverlay)
  const exit = useStore((s) => s.exitOverlay)
  useEffect(() => {
    enter()
    return exit
  }, [enter, exit])
}

const Says = ({ app, why }: { app: string; why: string }): React.JSX.Element => (
  <p className="mac-says">
    {app} says: <q>{why}</q>
  </p>
)

const Code = ({ helpers }: { helpers: MacAskHelper[] }): React.JSX.Element => (
  <div className="mac-code">
    {helpers.map((h) => (
      <div key={h.name}>
        <b>{h.kind === 'full' ? `The command “${h.name}”` : `The script “${h.name}”`}</b>
        <pre>{h.code}</pre>
      </div>
    ))}
  </div>
)

const lines = (t: string): string => {
  const n = t.replace(/\n$/, '').split('\n').length
  return n === 1 ? '1 line' : `${n} lines`
}
/** What the files of a command hold, closed until the person wants it. */
const Files = ({ files }: { files: MacAskFile[] }): React.JSX.Element => (
  <div className="mac-files">
    <p className="mac-warn">
      The command uses {files.length === 1 ? 'this file, which' : 'these files, which'} an agent may have written. Other files{' '}
      {files.length === 1 ? 'it uses' : 'they use'} are not shown.
    </p>
    {files.map((f) =>
      f.text === null ? (
        <p className="mac-file-not" key={f.name}>
          <b>{f.name}</b> {f.why}
        </p>
      ) : (
        <details key={f.name} data-testid="mac-file">
          <summary>
            Show {f.name} <small>{lines(f.text)}</small>
          </summary>
          <pre tabIndex={0}>{f.text}</pre>
        </details>
      )
    )}
  </div>
)

export function MacAskSheet(): React.JSX.Element | null {
  const [ask, setAsk] = useState<MacAsk | null>(null)
  useEffect(() => {
    const off = mac().onAsk(setAsk)
    // Loaded again with a question open: it is still open.
    void mac().open().then((a) => a && setAsk(a))
    return off
  }, [])
  return ask && <AskSheet key={ask.token} ask={ask} />
}

function AskSheet({ ask }: { ask: MacAsk }): React.JSX.Element {
  useOverApps()
  const app = useUserApps((s) => s.apps.find((a) => a.id === ask.appId))
  const [folder, setFolder] = useState(ask.kind === 'connect' ? ask.folder : null)
  const [why, setWhy] = useState('')
  const [code, setCode] = useState(false)
  // A press that was meant for the app does not land here.
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const t = setTimeout(() => setReady(true), 600)
    return () => clearTimeout(t)
  }, [])
  const answer = (yes: boolean): void => void mac().answer(ask.token, yes)
  const choose = async (): Promise<void> => {
    const r = await mac().folder(ask.token)
    if (!r) return
    if ('why' in r) return setWhy(r.why)
    setWhy('')
    setFolder(r.folder)
  }
  const fences = ask.kind === 'connect' ? ask.helpers.filter((h) => h.kind === 'fenced') : []
  const fulls = ask.kind === 'connect' ? ask.helpers.filter((h) => h.kind === 'full') : []
  const can = ready && (ask.kind === 'command' || !ask.needsFolder || !!folder)
  const title = ask.kind === 'connect' ? `Let ${ask.appName} use ${fences.length + fulls.length > 1 ? 'these' : 'this'} on your Mac?` : `Let ${ask.appName} run this command?`

  return (
    <div className="sc-scrim">
      <div
        className="sc-modal mac-ask"
        role="alertdialog"
        aria-modal="true"
        aria-label={title}
        data-testid="mac-ask"
        data-agent-off=""
        data-agent-pending=""
        tabIndex={-1}
        ref={(el) => {
          if (el && !el.contains(document.activeElement)) el.focus()
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return
          e.stopPropagation()
          answer(false)
        }}
      >
        <div className="mac-scroll">
          <div className="mac-marks" aria-hidden="true">
            {app && <AppTile app={app} size={52} />}
            <i />
            <span className="mac-us" />
          </div>
          <h2>{title}</h2>
          {ask.kind === 'connect' ? (
            <>
              <p className="mac-sub">
                {ask.changed
                  ? 'This app was changed since you allowed it, so Superagent asks again.'
                  : 'Your agent made this app. Superagent does the work and keeps it to this list.'}
              </p>
              <div className="mac-list">
                {fences.length > 0 && (
                  <div className="mac-row">
                    <div>
                      <b>{folder ? `Read the folder ${folder.name}` : 'Read one folder you choose'}</b>
                      <p>
                        Everything in it. It cannot change anything, go online, or read outside this folder.
                      </p>
                      {folder && <p className="mac-path">{folder.path}</p>}
                      {fences.map((h) => (
                        <Says key={h.name} app={ask.appName} why={h.why} />
                      ))}
                      {why && (
                        <p className="mac-no" role="alert">
                          {why}
                        </p>
                      )}
                    </div>
                    <button className="appsp-bt" data-testid="mac-folder" onClick={() => void choose()}>
                      {folder ? 'Change…' : 'Choose…'}
                    </button>
                  </div>
                )}
                {fulls.map((h) => (
                  <div className="mac-row" key={h.name}>
                    <div>
                      <b>Run the command “{h.name}”</b>
                      <p>With full access to your Mac. You see it and say yes, every time.</p>
                      <Says app={ask.appName} why={h.why} />
                    </div>
                    <span className="mac-always">Always asks</span>
                  </div>
                ))}
              </div>
              <p className="mac-foot-note">
                If any of this changes, Superagent asks you again.{' '}
                <button className="mac-link" aria-expanded={code} onClick={() => setCode(!code)}>
                  {code ? 'Hide details' : 'Show details'}
                </button>
              </p>
              {code && <Code helpers={ask.helpers} />}
            </>
          ) : (
            <>
              <p className="mac-sub">
                It runs with <b>full access to your Mac</b>: it can read, change and delete your files and go online.
              </p>
              <pre className="mac-command" data-testid="mac-command">
                {ask.command}
              </pre>
              <Says app={ask.appName} why={ask.why} />
              {ask.again && (
                <p className="mac-no" role="alert">
                  A file changed while you were deciding. This is how it is now.
                </p>
              )}
              {ask.files.length > 0 && <Files files={ask.files} />}
              <p className="mac-foot-note">Runs in {ask.cwd}. Disconnecting the app or quitting Superagent ends what it left running, but not a program that detached itself.</p>
            </>
          )}
        </div>
        <div className="mac-foot">
          <span>{ask.kind === 'connect' ? 'Take it back any time, above the app.' : 'This yes is for this one time.'}</span>
          <button className="appsp-bt" data-testid="mac-no" onClick={() => answer(false)}>
            {ask.kind === 'connect' ? 'Not now' : 'Don’t run'}
          </button>
          <button className="appsp-bt go" data-testid="mac-yes" disabled={!can} onClick={() => answer(true)}>
            {ask.kind === 'connect' ? 'Allow' : 'Run once'}
          </button>
        </div>
      </div>
    </div>
  )
}

const Plug = (): React.JSX.Element => (
  <svg className="toolbar-ic" viewBox="0 0 16 16" aria-hidden="true">
    <path d="M5.8 2v3M10.2 2v3M4 5h8v2.6a4 4 0 0 1-8 0zM8 11.6V14" />
  </svg>
)

/** Above an app that asks for this Mac: whether it is connected, and behind it what it did. */
export function MacButton({ app, words }: { app: UserApp; words: boolean }): React.JSX.Element | null {
  const [at, setAt] = useState<{ right: number; top: number } | null>(null)
  if (!app.mac) return null
  const { on, helpers, problem } = app.mac
  const label = on ? `${helpers} ${helpers === 1 ? 'connection' : 'connections'}` : problem ? 'Not connected' : 'Connect…'
  return (
    <>
      <button
        className={`uapp-act mac-button ${on ? 'on' : ''}`}
        data-testid="mac-button"
        title={on ? 'What this app may use of your Mac, and what it did' : 'This app would like to use your Mac'}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={!!at}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect()
          setAt({ right: Math.max(8, window.innerWidth - r.right), top: r.bottom + 6 })
        }}
      >
        <Plug />
        {words && <span className="uapp-act-words">{label}</span>}
      </button>
      {at && createPortal(<DidPanel app={app} at={at} close={() => setAt(null)} />, document.body)}
    </>
  )
}

const clock = (t: number): string => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
const isToday = (t: number): boolean => new Date(t).toDateString() === new Date().toDateString()
const when = (e: MacEvent): string => (isToday(e.at) ? clock(e.at) : new Date(e.at).toLocaleDateString([], { day: 'numeric', month: 'short' }))
/** The same thing many times in a row (a page that looks every minute) is one line. */
function folded(events: MacEvent[]): (MacEvent & { times: number })[] {
  const out: (MacEvent & { times: number })[] = []
  for (const e of events) {
    const l = out.at(-1)
    if (l && l.what === e.what && l.detail === e.detail && l.outcome === e.outcome && isToday(l.at) === isToday(e.at)) l.times++
    else out.push({ ...e, times: 1 })
  }
  return out
}

function DidPanel({ app, at, close }: { app: UserApp; at: { right: number; top: number }; close: () => void }): React.JSX.Element {
  useOverApps()
  const [view, setView] = useState<MacView | null>(null)
  const [may, setMay] = useState(!app.mac?.on)
  const [why, setWhy] = useState('')
  const box = useRef<HTMLDivElement>(null)
  const { id } = app
  const look = useCallback(() => void mac().view(id).then(setView), [id])
  useEffect(() => {
    look()
    return mac().onChanged(look)
  }, [look])
  useEffect(() => {
    box.current?.focus()
  }, [])
  const on = !!view?.state.on
  const events = view ? folded(view.events) : []
  return (
    <div className="mac-veil" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div
        ref={box}
        className="mac-panel"
        role="dialog"
        aria-label={`${app.name} and this Mac`}
        data-testid="mac-panel"
        data-agent-off=""
        tabIndex={-1}
        style={{ right: at.right, top: at.top }}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return
          e.stopPropagation()
          close()
        }}
      >
        <h2>{may ? `What ${app.name} may do` : events.length && events.every((e) => isToday(e.at)) ? `What ${app.name} did today` : `What ${app.name} did`}</h2>
        <div className="mac-events">
          {view && may && <MayDo app={app} view={view} />}
          {view && !may && !events.length && <p className="mac-none">Nothing yet.</p>}
          {!may &&
            events.map((e, i) => (
              <div className="mac-event" key={i} data-testid="mac-event">
                <time>{when(e)}</time>
                <div>
                  <b>{e.what}</b>
                  {(e.detail || e.times > 1) && <small>{[e.detail, e.times > 1 ? `${e.times} times` : ''].filter(Boolean).join(', ')}</small>}
                </div>
                <em className={e.outcome === 'Blocked' || e.outcome === 'Failed' ? 'bad' : ''}>{e.outcome}</em>
              </div>
            ))}
        </div>
        {why && (
          <p className="mac-no" role="alert">
            {why}
          </p>
        )}
        <div className="mac-foot">
          <button className="appsp-bt" onClick={() => setMay(!may)}>
            {may ? 'What it did' : 'What it may do'}
          </button>
          <span />
          {on || !!view?.running ? (
            <button className="appsp-bt" data-testid="mac-disconnect" onClick={() => void mac().disconnect(id).then(look)}>
              Disconnect all
            </button>
          ) : (
            view &&
            !view.state.problem &&
            view.helpers.length > 0 && (
              <button
                className="appsp-bt go"
                data-testid="mac-connect"
                onClick={() => {
                  close()
                  void mac().connect(id).then((w) => w && setWhy(w))
                }}
              >
                Connect…
              </button>
            )
          )}
        </div>
      </div>
    </div>
  )
}

function MayDo({ app, view }: { app: UserApp; view: MacView }): React.JSX.Element {
  const [code, setCode] = useState(false)
  if (view.state.problem)
    return (
      <p className="mac-none">
        Nothing: what it asks for cannot be read. {view.state.problem} Its agent can put that right.
      </p>
    )
  const fences = view.helpers.filter((h) => h.kind === 'fenced')
  const fulls = view.helpers.filter((h) => h.kind === 'full')
  const { on } = view.state
  return (
    <>
      {!on && <p className="mac-none">Nothing yet. It asks for this:</p>}
      {fences.length > 0 && (
        <div className="mac-event may">
          <div>
            <b>{view.folder && on ? `Read the folder ${view.folder.name}` : 'Read one folder you choose'}</b>
            {view.folder && on && <small>{view.folder.path}</small>}
            <small>It cannot change anything, go online, or read outside this folder.</small>
          </div>
        </div>
      )}
      {fulls.map((h) => (
        <div className="mac-event may" key={h.name}>
          <div>
            <b>Run the command “{h.name}”</b>
            <small>With full access to your Mac. You see it and say yes, every time.</small>
          </div>
        </div>
      ))}
      {view.helpers.length > 0 && (
        <button className="mac-link" aria-expanded={code} onClick={() => setCode(!code)}>
          {code ? 'Hide details' : 'Show details'}
        </button>
      )}
      {code && <Code helpers={view.helpers} />}
      {code && view.helpers.map((h) => <Says key={h.name} app={app.name} why={h.why} />)}
    </>
  )
}

/** Settings, Connections: every app that may use this Mac. */
export function AppConnections(): React.JSX.Element {
  const [list, setList] = useState<MacConnected[] | null>(null)
  const look = useCallback(() => void mac().connected().then(setList), [])
  useEffect(() => {
    look()
    return mac().onChanged(look)
  }, [look])
  return (
    <div className="mac-connections" data-testid="mac-connections" {...settingMark('connections.apps')}>
      <strong>Your apps</strong>
      <p>Apps your agent made that may use this Mac. Apps from other people never can.</p>
      {list?.map((a) => (
        <div className="mac-connected" key={a.id}>
          <AppTile app={a} size={28} />
          <div>
            <b>{a.name}</b>
            <span title={a.folder?.path}>{a.folder ? `Reads the folder ${a.folder.name}` : 'Runs commands, and asks each time'}</span>
          </div>
          <button className="settings-agent-btn" onClick={() => void mac().disconnect(a.id).then(look)}>
            Disconnect
          </button>
        </div>
      ))}
      {list && !list.length && <p className="mac-none">None is connected.</p>}
    </div>
  )
}
