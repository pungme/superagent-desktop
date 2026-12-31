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
    The agent “<bdi>{app}</bdi>” says: <q>{why}</q>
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
const Files = ({ files, others }: { files: MacAskFile[]; others: string[] }): React.JSX.Element => (
  <div className="mac-files">
    {files.length > 0 && (
      <p className="mac-warn">
        The command uses {files.length === 1 ? 'this file of the agent' : 'these files of the agent'}. Claude, Codex or Gemini may have written {files.length === 1 ? 'it' : 'them'}.
      </p>
    )}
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
    {others.length > 0 && (
      <details data-testid="mac-others">
        <summary>
          {others.length} more {others.length === 1 ? 'file' : 'files'} of the agent the command could use, not shown
        </summary>
        <p className="mac-file-not mac-ltr">{others.join(', ')}</p>
      </details>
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
  // A press that was meant for something else does not land on the yes: it waits, and every press
  // anywhere but on a yes that is ready lets it wait again (main holds to the same, SETTLE_MS).
  const [ready, setReady] = useState(false)
  const yes = useRef<HTMLButtonElement>(null)
  const isReady = useRef(false)
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>
    const set = (v: boolean): void => {
      isReady.current = v
      setReady(v)
    }
    const wait = (): void => {
      set(false)
      clearTimeout(t)
      t = setTimeout(() => set(true), 600)
    }
    const press = (e: PointerEvent): void => {
      if (!isReady.current || !yes.current?.contains(e.target as Node)) wait()
    }
    wait()
    window.addEventListener('pointerdown', press, true)
    return () => {
      clearTimeout(t)
      window.removeEventListener('pointerdown', press, true)
    }
  }, [])
  // Yes to a command only once its end, and what is said about it, was on the screen.
  const scroller = useRef<HTMLDivElement>(null)
  const end = useRef<HTMLDivElement>(null)
  const [seen, setSeen] = useState(ask.kind === 'connect')
  const look = useCallback(() => {
    const [s, e] = [scroller.current, end.current]
    if (s && e && e.getBoundingClientRect().bottom <= s.getBoundingClientRect().bottom + 1) setSeen(true)
  }, [])
  useEffect(() => {
    look()
    const r = new ResizeObserver(look)
    if (scroller.current) r.observe(scroller.current)
    return () => r.disconnect()
  }, [look])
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
  const others = ask.kind === 'command' ? ask.outside.filter((o) => o !== ask.installed) : []
  const can = ready && seen && (ask.kind === 'command' || !ask.needsFolder || !!folder)
  const [first, last] = ask.kind === 'connect' ? ['Let the agent', `use ${fences.length + fulls.length > 1 ? 'these' : 'this'} on your Mac?`] : ['Let the agent', 'run this command?']

  return (
    <div className="sc-scrim">
      <div
        className="sc-modal mac-ask"
        role="alertdialog"
        aria-modal="true"
        aria-label={`${first} “${ask.appName}” ${last}`}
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
        <div className="mac-scroll" ref={scroller} onScroll={look} data-testid="mac-scroll">
          <div className="mac-marks" aria-hidden="true">
            {app && <AppTile app={app} size={52} />}
            <i />
            <span className="mac-us" />
          </div>
          <h2>
            {first} “<bdi>{ask.appName}</bdi>” {last}
          </h2>
          {ask.kind === 'connect' ? (
            <>
              <p className="mac-sub">
                {ask.changed
                  ? 'This agent was changed since you allowed it, so Superagent asks again.'
                  : 'It was built for you here. Superagent does the work and keeps it to this list.'}
              </p>
              <div className="mac-list">
                {fences.length > 0 && (
                  <div className="mac-row">
                    <div>
                      <b>{folder ? `Read the folder ${folder.name}` : 'Read one folder you choose'}</b>
                      <p>
                        Everything in it, also passwords and keys kept in it. It cannot change anything, go online, or read outside this folder.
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
              {ask.files.length + ask.others.length > 0 && <Files files={ask.files} others={ask.others} />}
              {ask.installed && (
                <p className="mac-installed" data-testid="mac-installed">
                  It starts a program installed on your Mac, not part of the agent: <span className="mac-ltr">{ask.installed}</span>
                </p>
              )}
              {others.length > 0 && (
                <p className="mac-warn" data-testid="mac-outside">
                  It also uses {others.length === 1 ? 'this, which is' : 'these, which are'} not part of the agent, not shown here, and can still change after your yes:{' '}
                  <span className="mac-ltr">{others.join(', ')}</span>
                </p>
              )}
              <p className="mac-installed" data-testid="mac-later">
                Files outside this copy that the command or its scripts open can still change after your yes.
              </p>
              <div ref={end} />
              <p className="mac-foot-note">It runs in a private copy of the agent’s files, taken when this question opened. Later changes to the agent do not reach that copy, and what the command writes in it is thrown away. Disconnecting the agent or quitting Superagent ends what it left running, but not a program that detached itself.</p>
            </>
          )}
        </div>
        <div className="mac-foot">
          <span>{ask.kind === 'connect' ? 'Take it back any time, above its page.' : seen ? 'This yes is for this one time.' : 'Scroll down to read all of it first.'}</span>
          <button className="appsp-bt" data-testid="mac-no" onClick={() => answer(false)}>
            {ask.kind === 'connect' ? 'Not now' : 'Don’t run'}
          </button>
          <button className="appsp-bt go" data-testid="mac-yes" ref={yes} aria-disabled={!can} onClick={() => can && answer(true)}>
            {ask.kind === 'connect' ? 'Allow' : 'Run once'}
          </button>
        </div>
      </div>
    </div>
  )
}

/** Disconnected, and it could be written nowhere (main/app-mac-store.ts). */
const OFF_FOR_NOW = 'Disconnected, but Superagent could not save that. It is off until you quit Superagent, which keeps trying to save it. Your disk may be full.'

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
  const label = on ? `${helpers} ${helpers === 1 ? 'connection' : 'connections'}` : app.mac.notHere ? 'Not available here' : problem ? 'Not connected' : 'Connect…'
  return (
    <>
      <button
        className={`uapp-act mac-button ${on ? 'on' : ''}`}
        data-testid="mac-button"
        title={on ? 'What this agent may use of your Mac, and what it did' : 'This agent would like to use your Mac'}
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
        {(why || view?.state.unsaved) && (
          <p className="mac-no" role="alert">
            {why || OFF_FOR_NOW}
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
  if (view.state.notHere) return <p className="mac-none">{view.state.problem}</p>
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
  const [unsaved, setUnsaved] = useState(false)
  const look = useCallback(() => void mac().connected().then(setList), [])
  useEffect(() => {
    look()
    return mac().onChanged(look)
  }, [look])
  return (
    <div className="mac-connections" data-testid="mac-connections" {...settingMark('connections.apps')}>
      <strong>Your agents</strong>
      <p>Those built for you here that may use this Mac. Agents from other people never can.</p>
      {list?.map((a) => (
        <div className="mac-connected" key={a.id}>
          <AppTile app={a} size={28} />
          <div>
            <b>{a.name}</b>
            <span title={a.folder?.path}>{a.folder ? `Reads the folder ${a.folder.name}` : 'Runs commands, and asks each time'}</span>
          </div>
          <button className="settings-agent-btn" onClick={() => void mac().disconnect(a.id).then((late) => (setUnsaved(late), look()))}>
            Disconnect
          </button>
        </div>
      ))}
      {list && !list.length && <p className="mac-none">None is connected.</p>}
      {unsaved && (
        <p className="mac-no" role="alert">
          {OFF_FOR_NOW}
        </p>
      )}
    </div>
  )
}
