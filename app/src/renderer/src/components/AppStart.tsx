import { useEffect, useRef, useState } from 'react'
import { CATALOG, type AppAction, type AppAgent } from '../../../shared/app-catalog'
import { isMonth, monthAfter, monthOf, monthWords } from '../../../shared/months'
import type { AppGiven, AppTrouble, UserApp } from '../../../shared/user-apps'
import { showLocalMenu } from '../lib/local-menu'
import { changeApp, showStart, startApp } from '../lib/user-apps'
import { useStore } from '../state'
import { useProjectIcon } from '../hooks/useProjectIcon'
import { AppTile } from './AppTile'
import { FieldMic } from './FieldMic'
import { ProjectTile } from './ProjectIcon'

const toAgents = (): void =>
  void window.dispatchEvent(new CustomEvent('cove:open-settings', { detail: { section: 'agents' } }))

/** "1:05" since it started. */
export function spent(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

interface Place { id?: string; name: string; path: string }
/** The person's projects in the sidebar's order, without the computer itself. */
function projects(): Place[] {
  const all = useStore.getState().tree.flatMap((g) => g.workspaces)
  return all.filter((w) => w.kind !== 'browser' && w.path && w.id !== '__desktop_chat__').map((w) => ({ id: w.id, name: w.name, path: w.path }))
}
/** The web pages they keep as projects, by address. */
const pagesKept = (): Place[] =>
  useStore
    .getState()
    .tree.flatMap((g) => g.workspaces)
    .filter((w) => w.kind === 'browser' && /^https?:/i.test(w.browserUrl ?? ''))
    .map((w) => ({ id: w.id, name: w.name, path: w.browserUrl! }))
const isPage = (path: string): boolean => /^https?:/i.test(path)
const given = (all: string[]): AppGiven => {
  const paths = all.filter((p) => !isPage(p))
  const pages = all.filter(isPage)
  return { ...(paths.length ? { paths } : {}), ...(pages.length ? { pages } : {}) }
}
const CHOOSE = { project: 'Choose a project…', folder: 'Choose a folder…', files: 'Choose files…', pages: 'Choose a folder…' }
const nameOf = (path: string): string => path.replace(/\/+$/, '').split('/').pop() || path

interface Starting {
  busy: boolean
  error: { text: string; given: AppGiven; mail?: true } | null
  /** The conversation a button started in a project. */
  chat: { id: string; workspace: string } | null
  go: (given: AppGiven) => Promise<boolean>
  say: (text: string) => void
  /** Connects Apple Mail where it was missing, and then goes on with what was asked. */
  connect: (given: AppGiven) => Promise<void>
}
/** One start at a time; why it did not, and what it was given, to try again. */
function useStarting(app: UserApp): Starting {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Starting['error']>(null)
  const [chat, setChat] = useState<Starting['chat']>(null)
  const go = async (given: AppGiven): Promise<boolean> => {
    if (busy) return false
    setBusy(true)
    setError(null)
    setChat(null)
    const r = await startApp(app.id, given)
    setBusy(false)
    if (r.ok && r.chat) setChat(r.chat)
    else if (r.ok) showStart(app.id)
    else setError({ text: r.why, given, ...(r.mail ? { mail: true } : {}) })
    return r.ok
  }
  const connect = async (given: AppGiven): Promise<void> => {
    setBusy(true)
    const r = await window.cove.mailConnect().catch(() => null)
    setBusy(false)
    if (r?.connected) return void go(given)
    setError({ text: r?.error || 'Mail did not say yes. macOS asks once; you can change it in System Settings → Privacy & Security → Automation.', given, mail: true })
  }
  return { busy, error, chat, go, connect, say: (text) => setError({ text, given: {} }) }
}
/** The words, with a mic; Return or the button sends them. */
function Field({ label, button, busy, off, ready, first, extra, onEmpty, onSend }: {
  label: string
  button?: string
  busy: boolean
  /** It cannot be started now, and why stands above. */
  off?: boolean
  /** The button may be pressed without words. */
  ready?: boolean
  first?: boolean
  extra?: React.ReactNode
  /** The button with nothing written: what else it can start with. Without it, the box gets the keyboard. */
  onEmpty?: (at: HTMLElement) => void
  onSend: (words: string) => Promise<boolean>
}): React.JSX.Element {
  const [text, setText] = useState('')
  const box = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (first) box.current?.focus()
  }, [first])
  const words = text.trim()
  const send = (): void => {
    if (off) return
    if (!words && !ready) return box.current?.focus()
    void onSend(words).then((ok) => ok && setText(''))
  }
  return (
    <div className="uapp-field">
      <textarea
        ref={box}
        rows={1}
        aria-label={label}
        placeholder={label}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
          e.preventDefault()
          send()
        }}
      />
      <FieldMic field={() => box.current} setValue={setText} />
      {extra}
      {button && (
        <button className="uapp-job" disabled={busy || off} onClick={(e) => (onEmpty && !words && !ready ? onEmpty(e.currentTarget) : send())}>
          {busy ? 'Starting…' : button}
        </button>
      )}
    </div>
  )
}

const openChat = (c: { id: string; workspace: string }): void => {
  useStore.getState().setActive(c.workspace)
  useStore.getState().selectChat(c.workspace, c.id)
}
function Problem({ s }: { s: Starting }): React.JSX.Element | null {
  if (s.chat)
    return (
      <p className="uapp-open" role="status">
        <span>An agent is on it, in the project and on a branch of its own.</span>
        <button className="uapp-stop" onClick={() => openChat(s.chat!)}>
          Open its chat
        </button>
      </p>
    )
  if (!s.error) return null
  const { text, given, mail } = s.error
  return (
    <p className="uapp-trouble" role="alert">
      <span>{text}</span>
      {mail ? (
        <button className="uapp-job" disabled={s.busy} onClick={() => void s.connect(given)}>
          Connect Apple Mail
        </button>
      ) : (
        Object.keys(given).length > 0 && (
          <button className="uapp-job" disabled={s.busy} onClick={() => void s.go(given)}>
            Try again
          </button>
        )
      )}
    </p>
  )
}

/** Started for a month, into a folder: both are there already, so one press is enough. */
function MonthStart({ app, job, s, first }: { app: UserApp; job: AppAgent; s: Starting; first?: boolean }): React.JSX.Element {
  const [turned, setTurned] = useState('')
  const [folder, setFolder] = useState('')
  const begin = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (first) begin.current?.focus()
  }, [first])
  const latest = monthOf(new Date())
  const offer = app.agent?.offer
  const now = turned || (isMonth(offer?.month) ? offer.month : latest)
  const into = folder || offer?.folder || ''
  const choose = (): Promise<string> =>
    window.cove.userApps.choose('folder').then(([p]) => {
      if (p) setFolder(p)
      return p ?? ''
    })
  return (
    <>
      {offer?.first && job.start.before && (
        <p className="uapp-before" data-testid="app-before">
          {job.start.before}
        </p>
      )}
      <div className="uapp-month" data-testid="app-month">
        <div role="group" aria-label="Month">
          <button aria-label="Month before" disabled={s.busy} onClick={() => setTurned(monthAfter(now, -1))}>
            ‹
          </button>
          <b aria-live="polite">{monthWords(now)}</b>
          <button aria-label="Month after" disabled={s.busy || now >= latest} onClick={() => setTurned(monthAfter(now, 1))}>
            ›
          </button>
        </div>
        <button className="uapp-into" title={into} disabled={s.busy} onClick={() => void choose()}>
          {into ? (
            <>
              Into <b>{nameOf(into)}</b> <small>Change</small>
          </>
        ) : (
          'Choose a folder…'
        )}
      </button>
      <button
        ref={begin}
        className="uapp-job"
        disabled={s.busy}
        onClick={() => void (into ? Promise.resolve(into) : choose()).then((p) => (p ? s.go({ month: now, paths: [p] }) : false))}
      >
        {s.busy ? 'Starting…' : job.start.button}
      </button>
    </div>
    </>
  )
}

const HOW_FAR = { new: 'Not started yet', begun: 'Not finished', open: 'No result yet' }
/** Entries that wait for the agent, each with its button; the one picked in the page stands first. */
function Waiting({ app, job, s, most }: { app: UserApp; job: AppAgent; s: Starting; most: number }): React.JSX.Element {
  const [all, setAll] = useState(false)
  const items = app.agent?.open ?? []
  const shown = all ? items : items.slice(0, most)
  const { open, button } = job.start
  return (
    <>
      {shown.map((x) => (
        <p key={x.id} className="uapp-open" data-testid="app-open-item">
          <span>
            {open?.before} <b>{x.text}</b> {!open?.button && <small>{HOW_FAR[x.how ?? 'open']}</small>}
          </span>
          <button className="uapp-stop" disabled={s.busy} onClick={() => void s.go({ item: x.id })}>
            {open?.button ?? button}
          </button>
        </p>
      ))}
      {items.length > shown.length && (
        <button className="uapp-act" onClick={() => setAll(true)}>
          Show {items.length - shown.length} more
        </button>
      )}
    </>
  )
}

/**
 * An app whose limits hold in Claude alone, on a Mac where Claude is not signed in: said before anything is
 * pressed, with the way to connect it. Looks again when the person comes back to the window.
 */
function useNeedsClaude(job: AppAgent): boolean {
  const [needs, setNeeds] = useState(false)
  useEffect(() => {
    if (job.only !== 'claude') return
    let on = true
    const look = (): void =>
      void Promise.all([window.cove.envDetect(), window.cove.accountsList().catch(() => null)])
        // An account added here counts as well as the one of the Mac's own Claude Code.
        .then(([e, a]) => on && setNeeds(!e.claude?.loggedIn && !(e.claude?.installed && a?.claude.some((x) => x.kind !== 'login' && !x.needsAuth))))
        .catch(() => undefined)
    look()
    window.addEventListener('focus', look)
    // Connected in Settings, in this very window.
    const t = needs ? setInterval(look, 4000) : undefined
    return () => {
      on = false
      window.removeEventListener('focus', look)
      clearInterval(t)
    }
  }, [job.only, needs])
  return needs
}
function NeedsClaude({ app }: { app: UserApp }): React.JSX.Element {
  return (
    <p className="uapp-trouble" role="status" data-testid="app-needs-claude">
      <span>
        <b>{app.name} works with Claude only for now.</b> Its limits do not hold with other agents yet, and Claude is not connected on this Mac.
      </span>
      <button className="uapp-job" onClick={toAgents}>
        Connect Claude
      </button>
    </p>
  )
}

/** Dropping what the picker would take. */
function dropping(on: boolean, setOver: (over: boolean) => void, take: (paths: string[]) => void): React.HTMLAttributes<HTMLDivElement> {
  return {
    onDragOver: (e) => {
      if (!on || !e.dataTransfer.types.includes('Files')) return
      e.preventDefault()
      setOver(true)
    },
    onDragLeave: (e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setOver(false),
    onDrop: (e) => {
      setOver(false)
      if (!on) return
      e.preventDefault()
      e.stopPropagation()
      take([...e.dataTransfer.files].map((f) => window.cove.getPathForFile(f)).filter(Boolean))
    }
  }
}
const systemWay = (ways: string[]): 'both' | 'files' | 'folder' => (ways.includes('files') ? (ways.includes('folder') ? 'both' : 'files') : 'folder')

/** A project's button. For an app that looks at what waits to go out: with its icon and what the button does. */
function PlaceTile({ p, line, on, does, disabled, onClick }: { p: Place; line: string; on?: boolean; does?: string; disabled: boolean; onClick: () => void }): React.JSX.Element {
  return (
    <button className={`${on ? 'on' : ''}${does ? ' does' : ''}`} aria-pressed={on} title={p.path} disabled={disabled} onClick={onClick}>
      {does && p.id && <PlaceIcon p={{ id: p.id, path: p.path }} />}
      <b>{p.name}</b>
      <small>{line}</small>
      {does && <i>{does}</i>}
    </button>
  )
}
function PlaceIcon({ p }: { p: { id: string; path: string } }): React.JSX.Element {
  const kind = useStore((s) => s.tree.flatMap((g) => g.workspaces).find((w) => w.id === p.id)?.kind ?? 'app')
  const icon = useProjectIcon(p.id, p.path, kind)
  return <ProjectTile icon={icon} kind={kind} className="uapp-place" />
}

/**
 * A ready app's first screen: one thing to do, large, with what we already know as buttons (the person's
 * projects, and what changed in them this week). Superagent's own, not the page's: the page cannot start anything.
 */
export function AppFirst({ app, job, children }: { app: UserApp; job: AppAgent; children?: React.ReactNode }): React.JSX.Element {
  const needs = useNeedsClaude(job)
  const starting = useStarting(app)
  // Nothing to press that could not start.
  const s = needs ? { ...starting, busy: true } : starting
  const [over, setOver] = useState(false)
  const [picked, setPicked] = useState<string[] | null>(null)
  const [pulse, setPulse] = useState<Record<string, number>>({})
  const [every, setEvery] = useState(false)
  const [waits, setWaits] = useState<Record<string, string>>({})
  const { start } = job
  const ways = start.choose ?? []
  const g = app.agent
  const line = CATALOG.find((c) => c.id === app.catalogId)?.line ?? app.name
  const known = [...(ways.includes('project') ? projects() : []), ...(ways.includes('pages') ? pagesKept() : [])]
  const some = known.length > 0
  useEffect(() => {
    if (some) void window.cove.userApps.pulse().then(setPulse).catch(() => undefined)
  }, [some])
  const busiest = [...known].sort((a, b) => (pulse[b.path] ?? 0) - (pulse[a.path] ?? 0))
  // Those that changed this week are ticked already, until the person ticks one themselves.
  const ticked = start.many ? (picked ?? busiest.filter((p) => pulse[p.path]).slice(0, 5).map((p) => p.path)) : []
  const tiles = [...busiest, ...ticked.filter((p) => !known.some((k) => k.path === p)).map((path) => ({ path, name: nameOf(path) }))]
  const shown = every ? tiles : tiles.slice(0, 6)
  // What waits in those on screen, a few at a time: the first ones do not wait for the last.
  const asked = start.tiles ? shown.filter((p) => !isPage(p.path)).map((p) => p.path).join('\n') : ''
  useEffect(() => {
    let on = true
    for (const path of asked.split('\n').filter(Boolean))
      void window.cove.userApps.tiles(app.id, [path]).then((r) => on && setWaits((w) => ({ ...w, ...r }))).catch(() => undefined)
    return () => {
      on = false
    }
  }, [asked, app.id])
  const give = (paths: string[]): void => {
    if (!paths.length) return
    if (start.many) setPicked([...new Set([...ticked, ...paths])])
    else void s.go(given(paths))
  }
  const other = (): void => void window.cove.userApps.choose(systemWay(ways)).then(give)
  const more = ways.length > 0 && (
    <button className="uapp-act" disabled={s.busy} onClick={other}>
      {some ? { both: 'Files or another folder…', files: 'Files…', folder: 'Another folder…' }[systemWay(ways)] : CHOOSE[ways.includes('files') ? 'files' : 'folder']}
    </button>
  )
  // It answered without putting anything in, such as with a question: what is said next goes on with that.
  const goesOn = !!children
  return (
    <div className={`uapp-first${over ? ' over' : ''}`} data-testid="app-first" {...dropping(ways.length > 0 && !needs, setOver, give)}>
      <div className="uapp-first-in">
        <AppTile app={app} size={68} />
        <h1>{start.title ?? line}</h1>
        {!needs && g?.job?.trouble && <Trouble trouble={g.job.trouble} what={g.job.what} found={g.job.found} result={g.job.result} again={() => void s.go({ again: true })} busy={s.busy} />}
        {needs && <NeedsClaude app={app} />}
        {children && (
          <div className="uapp-answered">
            {children}
            <button className="uapp-stop" onClick={() => changeApp(app.id)}>
              Read it all
            </button>
          </div>
        )}
        {!start.open?.apart && <Waiting app={app} job={job} s={s} most={3} />}
        {some && (
          <div className={`uapp-projects${needs ? ' off' : ''}`} role="group" aria-label={start.many ? 'Projects for it' : 'Start with a project'}>
            {shown.map((p) => {
              const on = ticked.includes(p.path)
              const n = pulse[p.path]
              const line = isPage(p.path) ? p.path.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/.*$/, '') : start.tiles ? (waits[p.path] ?? ' ') : n ? `${n} ${n === 1 ? 'change' : 'changes'} this week` : n === 0 ? 'No commits this week' : ' '
              return (
                <PlaceTile
                  key={p.path}
                  p={p}
                  line={line}
                  on={start.many ? on : undefined}
                  does={start.tiles && start.button}
                  disabled={s.busy}
                  onClick={() => (start.many ? setPicked(on ? ticked.filter((x) => x !== p.path) : [...ticked, p.path]) : give([p.path]))}
                />
              )
            })}
            {tiles.length > shown.length && (
              <button className="more" onClick={() => setEvery(true)}>
                <b>{tiles.length - shown.length} more…</b>
              </button>
            )}
          </div>
        )}
        {start.month && !goesOn ? <MonthStart app={app} job={job} s={s} first /> : <Field
          label={goesOn ? 'Answer, or say what to change' : start.hint}
          button={goesOn ? 'Send' : start.button}
          busy={starting.busy}
          off={needs}
          ready={ticked.length > 0}
          first
          extra={!goesOn && more}
          onEmpty={ways.length && !goesOn ? other : undefined}
          onSend={(words) => s.go({ words, ...given(ticked), ...(goesOn && !ticked.length ? { follow: true } : {}) })}
        />}
        <Problem s={s} />
        {(job.never || job.know) && <p className="uapp-never">{[job.never, ...(job.know ?? [])].filter(Boolean).join(' ')}</p>}
        {(!g?.blank || !(start.tiles || start.month)) && (
          <button className="uapp-act" onClick={() => showStart(app.id, 'page')}>
            {g?.blank ? 'Fill it in by hand' : 'Back to what is there'}
          </button>
        )}
      </div>
    </div>
  )
}

/**
 * Above an app that has something in it: what came out and the next step, in one row, and the box to go on. Before
 * its first job, or when one stopped, the box starts a new one.
 */
export function AppStartField({ app, job, done, children }: { app: UserApp; job: AppAgent; done?: React.ReactNode; children?: React.ReactNode }): React.JSX.Element {
  const needs = useNeedsClaude(job)
  const starting = useStarting(app)
  const s = needs ? { ...starting, busy: true } : starting
  const [over, setOver] = useState(false)
  const { start } = job
  const g = app.agent
  const actions = [...(job.actions ?? [])].sort((a, b) => Number(b.label === g?.next) - Number(a.label === g?.next))
  const ways = start.choose ?? []
  const act = async (x: AppAction): Promise<void> => {
    if (x.pdf) {
      if ((await window.cove.userApps.pdf(app.id)) === 'failed') s.say('The PDF could not be saved. Choose another folder, or free some space.')
      return
    }
    if (x.show) {
      if (!(await window.cove.userApps.showFolder(app.id, x.label))) s.say('There is no saved file to show yet, or it was moved.')
      return
    }
    const paths = x.choose ? await window.cove.userApps.choose(x.choose) : undefined
    if (paths && !paths.length) return
    void s.go({ action: x.label, ...(paths ? { paths } : {}) })
  }
  const give = (paths: string[]): void => {
    if (paths.length) void s.go({ paths, ...(done ? { follow: true } : {}) })
  }
  const choose = (at: HTMLElement): void => {
    const other = (): void => void window.cove.userApps.choose(systemWay(ways)).then(give)
    const mine = ways.includes('project') ? projects() : []
    if (!mine.length) return other()
    const r = at.getBoundingClientRect()
    showLocalMenu(r.left, r.bottom + 4, [
      ...mine.slice(0, 14).map((p) => ({ label: p.name, run: () => give([p.path]) })),
      ...(ways.length > 1 || mine.length > 14 ? [{ label: { both: 'Files or another folder…', files: 'Files…', folder: 'Another folder…' }[systemWay(ways)], run: other }] : [])
    ])
  }
  const open = async (): Promise<void> => {
    const r = await window.cove.userApps.openPicked(app.id)
    if (typeof r === 'string') window.open(r)
    else if (!r) s.say('That file is not there any more.')
  }
  return (
    <div className={`uapp-start${over ? ' over' : ''}`} data-testid="app-start" {...dropping(ways.length > 0 && !needs, setOver, give)}>
      {needs && <NeedsClaude app={app} />}
      {!needs && g?.job?.trouble && <Trouble trouble={g.job.trouble} what={g.job.what} found={g.job.found} result={g.job.result} again={() => void s.go({ again: true })} busy={s.busy} />}
      {(done || children) && (
        <div className="uapp-done">
          {done}
          <span className="uapp-next">
            {done &&
              actions.map((x, i) => (
                <button key={x.label} className={i ? 'uapp-stop' : 'uapp-job'} disabled={s.busy} onClick={() => void act(x)}>
                  {x.label}
                </button>
              ))}
            {done && (
              <button className="uapp-stop" onClick={() => showStart(app.id, 'start')}>
                New
              </button>
            )}
            {children}
          </span>
        </div>
      )}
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
      <Waiting app={app} job={job} s={s} most={done ? 1 : 3} />
      {start.month && !done ? <MonthStart app={app} job={job} s={s} /> : <Field
        label={done ? (job.follow ?? 'Ask about this, or say what to change') : start.hint}
        button={done ? 'Send' : start.button}
        busy={starting.busy}
        off={needs}
        extra={
          ways.length > 0 &&
          !done && (
            <button className="uapp-act" disabled={s.busy} aria-haspopup="menu" onClick={(e) => choose(e.currentTarget)}>
              {CHOOSE[ways[0]]}
            </button>
          )
        }
        onEmpty={ways.length && !done ? choose : undefined}
        onSend={(words) => s.go({ words, ...(done ? { follow: true } : {}) })}
      />}
      <Problem s={s} />
    </div>
  )
}

/** Why it stopped, in plain words, and the one button that helps. */
function Trouble({ trouble, what, found, result, again, busy }: { trouble: AppTrouble; what: string; found?: string; result?: string; again: () => void; busy: boolean }): React.JSX.Element {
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
        <b>{what}</b> {nobody ? 'It runs on Claude, Codex or Gemini, and none of them is signed in.' : trouble.text}
        {result && <small> {result}.</small>}
        {found && <small> What it found so far is kept: {found}.</small>}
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

/** What a step was, once it is done. */
const past = (t: string): string =>
  t.replace(/^Reading /, 'Read ').replace(/^Searching for /, 'Searched for ').replace(/^Searching/, 'Searched').replace(/^Looking at /, 'Looked at ').replace(/^Changing/, 'Changed')

/**
 * While it works: the step it is on, those done, what it has found, and Stop. The whole screen until the first
 * result is there (`full`), a strip above the page from then on. A bar moves only while this shows.
 */
export function AppWorking({ app, now, full }: { app: UserApp; now: number; full?: boolean }): React.JSX.Element {
  const [stopping, setStopping] = useState(false)
  const g = app.agent
  const steps = g?.job?.steps ?? []
  const running = steps.at(-1)
  // Its own words for what it is on, or the step that still runs. Between two steps it thinks.
  const own = g?.now && !/^(Working on it|Putting its)/.test(g.now) && !steps.some((s) => s.text === g.now) ? g.now : undefined
  const on = g?.needs
    ? g.needs === 'permission'
      ? 'Asks for your permission'
      : 'Asks you something'
    : (g?.job?.waits ?? own ?? (running && !running.done ? running.text : steps.length || g?.job?.found ? 'Thinking it through' : 'Getting started'))
  const ticked = steps.filter((s) => s.done && s.text !== on).slice(full ? -4 : -3)
  const status = (
    <p role="status">
      <i className="uapp-dot" aria-hidden="true" />
      <span>{on}</span>
      {g?.job?.found && <em>{g.job.found}</em>}
      {g?.job && <small>{spent(now - g.job.at)}</small>}
    </p>
  )
  return (
    <div className={`uapp-working${full ? ' full' : ''}`} data-testid="app-working">
      {full && <AppTile app={app} size={68} />}
      <div className="uapp-working-words">
        {g?.job && (full ? <h1>{g.job.what}</h1> : <b title={g.job.what}>{g.job.what}</b>)}
        {!full && status}
        {ticked.length > 0 && (
          <ul aria-label="Done so far">
            {ticked.map((s) => (
              <li key={s.text}>{past(s.text)}</li>
            ))}
          </ul>
        )}
        {full && status}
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
