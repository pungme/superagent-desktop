import { useEffect, useRef, useState } from 'react'
import type { AppAction, AppAgent } from '../../../shared/app-catalog'
import type { AppGiven, AppTrouble, UserApp } from '../../../shared/user-apps'
import { showLocalMenu } from '../lib/local-menu'
import { changeApp, refreshApps, startApp } from '../lib/user-apps'
import { isMonth, monthAfter, monthWords } from '../../../shared/invoices'
import { useStore } from '../state'
import { FieldMic } from './FieldMic'

const toAgents = (): void =>
  void window.dispatchEvent(new CustomEvent('cove:open-settings', { detail: { section: 'agents' } }))

/** "1:05" since it started. */
export function spent(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** The person's projects in the sidebar's order, without the computer itself. */
function projects(): { name: string; path: string }[] {
  const all = useStore.getState().tree.flatMap((g) => g.workspaces)
  return all.filter((w) => w.kind !== 'browser' && w.path && w.id !== '__desktop_chat__').map((w) => ({ name: w.name, path: w.path }))
}
const CHOOSE = { project: 'Choose a project…', folder: 'Choose a folder…', files: 'Choose files…' }

/**
 * Where a ready app is given its job: the person's Return, click, chosen project, folder or dropped file is
 * the start (main/user-app-start.ts). Superagent's own field, not the page's: the page cannot start anything.
 * Under a result it is the follow-up box, with the app's own buttons.
 */
export function AppStartField({ app, job }: { app: UserApp; job: AppAgent }): React.JSX.Element {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ text: string; given: AppGiven; mail?: true } | null>(null)
  const [over, setOver] = useState(false)
  const [anew, setAnew] = useState(false)
  const [all, setAll] = useState(false)
  const [month, setMonth] = useState('')
  const [folder, setFolder] = useState('')
  const box = useRef<HTMLTextAreaElement>(null)
  const begin = useRef<HTMLButtonElement>(null)
  const { start, actions = [] } = job
  const g = app.agent
  const first = !g?.job && !g?.last && !g?.open
  const done = !!g?.last && !g.job?.trouble
  const follow = done && !anew
  // Nothing in it yet: the one thing to do has the cursor.
  useEffect(() => {
    if (first) (box.current ?? begin.current)?.focus()
    // Only as it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [app.id])
  // What the person picks in the page is kept by the page: nothing tells the window, so it looks.
  const looks = !!(start.open || job.opens)
  useEffect(() => {
    if (!looks) return
    const t = setInterval(() => document.hasFocus() && void refreshApps(), 1500)
    return () => clearInterval(t)
  }, [looks])

  const go = async (given: AppGiven): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    const r = await startApp(app.id, given)
    setBusy(false)
    if (!r.ok) return setError({ text: r.why, given, ...(r.mail ? { mail: true } : {}) })
    setAnew(false)
    if (given.words !== undefined) setText('')
  }
  const words = text.trim()
  const withPaths = (paths: string[]): void => {
    if (paths.length) void go({ words, paths, ...(follow ? { follow: true } : {}) })
  }
  const send = (): void => {
    if (words) void go({ words, ...(follow ? { follow: true } : {}) })
    else box.current?.focus()
  }
  const act = async (x: AppAction): Promise<void> => {
    const paths = x.choose ? await window.cove.userApps.choose(x.choose) : undefined
    if (paths && !paths.length) return
    void go({ action: x.label, ...(paths ? { paths } : {}) })
  }
  const choose = (at: HTMLElement): void => {
    const ways = start.choose ?? []
    const system = ways.includes('files') ? (ways.includes('folder') ? 'both' : 'files') : 'folder'
    const other = (): void => void window.cove.userApps.choose(system).then(withPaths)
    const mine = ways.includes('project') ? projects() : []
    if (!mine.length) return other()
    const r = at.getBoundingClientRect()
    showLocalMenu(r.left, r.bottom + 4, [
      ...mine.slice(0, 14).map((p) => ({ label: p.name, run: () => withPaths([p.path]) })),
      ...(ways.length > 1 || mine.length > 14 ? [{ label: { both: 'Files or another folder…', files: 'Files…', folder: 'Another folder…' }[system], run: other }] : [])
    ])
  }
  const open = async (): Promise<void> => {
    const r = await window.cove.userApps.openPicked(app.id)
    if (typeof r === 'string') window.open(r)
    else if (!r) setError({ text: 'That file is not there any more.', given: {} })
  }
  // Started for a month: nothing to type, only the month and the folder, both already chosen.
  const now = month || g?.offer?.month || ''
  const into = folder || g?.offer?.folder || ''
  const byMonth = !!start.month && !follow && isMonth(now)
  const latest = new Date().toLocaleDateString('sv').slice(0, 7)
  const connect = async (given: AppGiven): Promise<void> => {
    setBusy(true)
    const r = await window.cove.mailConnect().catch(() => null)
    setBusy(false)
    if (r?.connected) return go(given)
    setError({ text: r?.error || 'Mail did not say yes. macOS asks once; you can change it in System Settings → Privacy & Security → Automation.', given, mail: true })
  }
  const items = g?.open ?? []
  const shown = all ? items : items.slice(0, follow || g?.job?.trouble ? 1 : 3)
  const hint = follow ? (job.follow ?? 'Ask about this, or say what to change') : start.hint
  const ways = start.choose
  return (
    <div
      className={`uapp-start${over ? ' over' : ''}${first ? ' first' : ''}`}
      data-testid="app-start"
      onDragOver={(e) => {
        if (!ways || !e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false)
        if (!ways) return
        e.preventDefault()
        e.stopPropagation()
        withPaths([...e.dataTransfer.files].map((f) => window.cove.getPathForFile(f)).filter(Boolean))
      }}
    >
      {g?.job?.trouble && <Trouble trouble={g.job.trouble} what={g.job.what} again={() => void go({ again: true })} busy={busy} />}
      {g?.picked && (
        <p className="uapp-open" data-testid="app-picked">
          <span>
            <b>{g.picked.text}</b> <small>{g.picked.where}</small>
          </span>
          <button className="uapp-stop" onClick={() => void open()}>
            {/^https?:/i.test(g.picked.where) ? 'Open the page' : 'Show the file'}
          </button>
        </p>
      )}
      {shown.map((x) => (
        <p key={x.id} className="uapp-open" data-testid="app-open-item">
          <span>
            <b>{x.text}</b> {!start.open?.button && <small>Not started yet</small>}
          </span>
          <button className="uapp-job" disabled={busy} onClick={() => void go({ item: x.id })}>
            {start.open?.button ?? start.button}
          </button>
        </p>
      ))}
      {items.length > shown.length && (
        <button className="uapp-act" onClick={() => setAll(true)}>
          Show {items.length - shown.length} more
        </button>
      )}
      {byMonth && g?.offer?.first && start.before && (
        <p className="uapp-before" data-testid="app-before">
          {start.before}
        </p>
      )}
      {byMonth && (
        <div className="uapp-month" data-testid="app-month">
          <div role="group" aria-label="Month">
            <button aria-label="Month before" onClick={() => setMonth(monthAfter(now, -1))}>
              ‹
            </button>
            <b aria-live="polite">{monthWords(now)}</b>
            <button aria-label="Month after" disabled={now >= latest} onClick={() => setMonth(monthAfter(now, 1))}>
              ›
            </button>
          </div>
          <button className="uapp-into" title={into} disabled={busy} onClick={() => void window.cove.userApps.choose('folder').then(([p]) => p && setFolder(p))}>
            Into <b>{into.split('/').pop()}</b> <small>Change</small>
          </button>
          <button ref={begin} className="uapp-job" disabled={busy} onClick={() => void go({ month: now, paths: [into] })}>
            {busy ? 'Starting…' : start.button}
          </button>
        </div>
      )}
      {!byMonth && <div className="uapp-field">
        <textarea
          ref={box}
          rows={1}
          aria-label={hint}
          placeholder={hint}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
            e.preventDefault()
            send()
          }}
        />
        <FieldMic field={() => box.current} setValue={setText} />
        {ways && !follow && (
          <button className="uapp-act" disabled={busy} aria-haspopup="menu" onClick={(e) => choose(e.currentTarget)}>
            {CHOOSE[ways[0]]}
          </button>
        )}
        <button className="uapp-job" disabled={busy || !words} onClick={send}>
          {busy ? 'Starting…' : follow ? 'Send' : start.button}
        </button>
      </div>}
      {error && (
        <p className="uapp-trouble" role="alert">
          <span>{error.text}</span>
          {error.mail && (
            <button className="uapp-job" disabled={busy} onClick={() => void connect(error.given)}>
              Connect Apple Mail
            </button>
          )}
          {!error.mail && Object.keys(error.given).length > 0 && (
            <button className="uapp-job" onClick={() => void go(error.given)}>
              Try again
            </button>
          )}
        </p>
      )}
      {done && (
        <p className="uapp-next">
          {actions.map((x) => (
            <button key={x.label} className="uapp-stop" disabled={busy} onClick={() => void act(x)}>
              {x.label}
            </button>
          ))}
          <button
            className="uapp-act"
            onClick={() => {
              setAnew(follow)
              box.current?.focus()
            }}
          >
            {follow ? 'Start a new one' : 'Back to this one'}
          </button>
        </p>
      )}
    </div>
  )
}

/** Why it stopped, in plain words, and the one button that helps. */
function Trouble({ trouble, what, again, busy }: { trouble: AppTrouble; what: string; again: () => void; busy: boolean }): React.JSX.Element {
  const [nobody, setNobody] = useState(false)
  const [signing, setSigning] = useState(false)
  // An agent that never began may be one that was never signed in: only then is it worth asking.
  useEffect(() => {
    if (trouble.why !== 'failed') return
    let on = true
    void window.cove
      .envDetect()
      .then((e) => on && setNobody(![e.claude, e.codex, e.antigravity].some((x) => x?.loggedIn)))
      .catch(() => undefined)
    return () => {
      on = false
    }
  }, [trouble.why])
  const why = nobody ? 'signin' : trouble.why
  const { accountId } = trouble
  return (
    <p className="uapp-trouble" role="alert" data-why={why}>
      <span>
        <b>{what}</b> {nobody ? 'No agent is signed in.' : trouble.text}
      </span>
      {why === 'signin' && (
        <button
          className="uapp-job"
          disabled={signing}
          onClick={() => {
            if (!accountId) return toAgents()
            setSigning(true)
            void window.cove.accountsSignIn(accountId).finally(() => setSigning(false))
          }}
        >
          {signing ? 'Finish in the sign-in window…' : 'Sign in'}
        </button>
      )}
      {why === 'limit' && (
        <button className="uapp-job" onClick={toAgents}>
          Use another account…
        </button>
      )}
      {!(why === 'signin' && accountId) && (
        <button className={why === 'signin' || why === 'limit' ? 'uapp-act' : 'uapp-job'} disabled={busy} onClick={again}>
          {why === 'stopped' ? 'Start again' : 'Try again'}
        </button>
      )}
    </p>
  )
}

/** While it works: the step it is on, what it has found, and Stop. A bar moves only while this shows. */
export function AppWorking({ app, now }: { app: UserApp; now: number }): React.JSX.Element {
  const [stopping, setStopping] = useState(false)
  const g = app.agent
  const steps = g?.job?.steps ?? []
  // Its own words for what it is on, or the step that still runs. Between two steps it thinks.
  const running = steps.at(-1)
  const on = g?.job?.waits ?? (g?.now && !/^(Working on it|Putting its)/.test(g.now) && g.now !== running?.text ? g.now : running && !running.done ? running.text : steps.length || g?.job?.found ? 'Thinking it through' : 'Getting started')
  const ticked = steps.filter((s) => s.done && s.text !== on)
  return (
    <div className="uapp-working" data-testid="app-working">
      <div className="uapp-working-words">
        {g?.job && <b title={g.job.what}>{g.job.what}</b>}
        <p role="status">
          <i className="uapp-dot" aria-hidden="true" />
          <span>{g?.needs ? (g.needs === 'permission' ? 'Asks for your permission' : 'Asks you something') : on}</span>
          {g?.job?.found && <em>{g.job.found}</em>}
          {g?.job && <small>{spent(now - g.job.at)}</small>}
        </p>
        {ticked.length > 0 && (
          <ul aria-label="Done so far">
            {ticked.slice(-3).map((s) => (
              <li key={s.text}>{s.text.replace(/^Reading /, 'Read ').replace(/^Searching for /, 'Searched for ').replace(/^Searching/, 'Searched').replace(/^Looking at /, 'Looked at ').replace(/^Changing/, 'Changed')}</li>
            ))}
          </ul>
        )}
      </div>
      {g?.needs && (
        <button className="uapp-job" onClick={() => changeApp(app.id)}>
          Answer it
        </button>
      )}
      <button
        className="uapp-stop"
        disabled={stopping}
        onClick={() => {
          setStopping(true)
          void window.cove.userApps.stop(app.id).finally(() => setStopping(false))
        }}
      >
        Stop
      </button>
      {!g?.needs && !g?.job?.waits && <div className="uapp-bar-run" aria-hidden="true" />}
    </div>
  )
}
