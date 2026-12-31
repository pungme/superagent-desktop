import { useEffect, useRef, useState } from 'react'
import { agentOf } from '../../../shared/app-catalog'
import { isInboxApp } from '../../../shared/inbox'
import { isMeetingsApp } from '../../../shared/meetings'
import { DAYS, OWN_JOB_CHANGED, parseSchedule, scheduleWords } from '../../../shared/app-schedule'
import type { UserApp } from '../../../shared/user-apps'
import { appFills, changeApp, closeOwnTime, setOwnTime, useUserApps } from '../lib/user-apps'
import { useStore } from '../state'
import { AppFirst, AppStartField, AppWorking } from './AppStart'

/** "just now", "12 min ago", "3 h ago", "Friday", "4 Dec". */
export function agoWords(at: number, now: number): string {
  const m = Math.floor((now - at) / 60_000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m} min ago`
  if (m < 12 * 60) return `${Math.floor(m / 60)} h ago`
  const d = new Date(at)
  return m < 6 * 24 * 60
    ? d.toLocaleDateString(undefined, { weekday: 'long' })
    : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

/** One line on what an app's agent is at: the same words on the Apps page and above the app. */
export function agentLine(a: UserApp, now: number): { kind: 'now' | 'needs' | 'last' | 'stopped' | 'ready'; text: string; when?: string } {
  const g = a.agent
  if (g?.needs) return { kind: 'needs', text: g.needs === 'permission' ? 'Asks for your permission' : 'Asks you something' }
  if (a.working) return { kind: 'now', text: a.empty ? 'Building it for you' : (g?.now ?? 'Working on it') }
  if (isMeetingsApp(a)) return { kind: 'ready', text: 'Records when you press Record' }
  if (isInboxApp(a)) return { kind: 'ready', text: a.own?.on ? `Reads by itself: ${scheduleWords(a.own.when)}` : 'Reads your mail when you press it' }
  if (g?.stopped) return { kind: 'stopped', text: 'Stopped before it answered', when: agoWords(g.stopped, now) }
  if (g?.last) return { kind: 'last', text: g.last.text, when: agoWords(g.last.at, now) }
  return { kind: 'ready', text: 'Ready for its first job' }
}

export function useNow(every = 30_000): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), every)
    return () => clearInterval(t)
  }, [every])
  return now
}

const nextDay = (at: number): string =>
  new Date(at).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })

/** Above an app: its agent. What it is given, what it does now or did last, what it needs, and when it works by itself. */
export function AppAgentStrip({ app }: { app: UserApp }): React.JSX.Element | null {
  const now = useNow(app.working ? 1000 : 30_000)
  const line = agentLine(app, now)
  const job = agentOf(app)
  // It has its own start, progress and result, and is never given a job through its chat.
  if (isInboxApp(app)) return null
  const running = line.kind === 'now' || line.kind === 'needs'
  const full = useUserApps((s) => appFills(app, s.shows))
  if (!job)
    return (
      <div className={`uapp-agentbar ${line.kind}`} data-testid="app-agent" data-state={line.kind}>
        <Doing line={line} />
        <button className="uapp-job" disabled={line.kind === 'now'} onClick={() => changeApp(app.id)}>
          {line.kind === 'needs' ? 'Answer it' : 'Give it a job'}
        </button>
      </div>
    )
  const trouble = !running && app.agent?.job?.trouble
  // While a new one is being asked for, the last answer is not what this screen is about.
  const said = line.kind === 'last' && !trouble && !(full && !app.agent?.blank)
  const done = said && (
    <>
      <Doing line={line} found={app.agent?.job?.found} open={app.agent?.last?.open} />
      {app.agent?.last?.answer && (
        <button className="uapp-act" onClick={() => changeApp(app.id)}>
          Read its answer
        </button>
      )}
    </>
  )
  return (
    <div className={`uapp-agentpanel ${line.kind}${full ? ' full' : ''}`} data-testid="app-agent" data-state={trouble ? 'trouble' : line.kind}>
      {running ? (
        <AppWorking app={app} now={now} full={full} />
      ) : full ? (
        <AppFirst key={app.id} app={app} job={job}>
          {done}
        </AppFirst>
      ) : (
        <AppStartField key={app.id} app={app} job={job} done={done}>
          <OwnTime app={app} />
        </AppStartField>
      )}
    </div>
  )
}

function Doing({ line, found, open }: { line: ReturnType<typeof agentLine>; found?: string; open?: boolean }): React.JSX.Element {
  return (
    <>
      <i className="uapp-dot" aria-hidden="true" />
      <p className="uapp-doing" role="status" title={line.text}>
        <b>{{ now: 'Now', needs: 'Needs you', last: open ? 'Not finished' : found ? `Done, ${found}` : 'Done', stopped: 'Last', ready: '' }[line.kind]}</b>
        <span>{line.text}</span>
        {line.when && <small>{line.when}</small>}
      </p>
    </>
  )
}

/** "By itself: Fridays at 3 PM", or the way to switch that on. */
function OwnTime({ app }: { app: UserApp }): React.JSX.Element | null {
  const { own } = app
  if (!agentOf(app)?.own) return null
  return own?.on ? (
    <span className="uapp-own on">
      <button
        className="uapp-act"
        title={own.missed ? `Last time: ${own.missed}` : `Next: ${nextDay(own.next)}. Press to change it.`}
        onClick={() => useUserApps.setState({ ownTime: app.id })}
      >
        {own.missed ? <em>Not done last time</em> : 'By itself'}: {scheduleWords(own.when)}
      </button>
      <button className="uapp-act" aria-label="Stop working by itself" onClick={() => void setOwnTime(app.id, null)}>
        Stop
      </button>
    </span>
  ) : (
    <button className="uapp-act uapp-own" onClick={() => useUserApps.setState({ ownTime: app.id })}>
      {own?.missed === OWN_JOB_CHANGED ? 'Its own job changed. Look again…' : 'Let it work by itself…'}
    </button>
  )
}

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const HOURS = Array.from({ length: 33 }, (_, i) => `${String(6 + Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`)
const hourWords = (t: string): string => {
  const [h, m] = t.split(':').map(Number)
  return new Date(2026, 0, 5, h, m).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}

/** "Let it work by itself": what it will do, when, and what that means, before anything is switched on. */
export function OwnTimeSheet({ id }: { id: string }): React.JSX.Element | null {
  const app = useUserApps((s) => s.apps.find((a) => a.id === id))
  const own = app && agentOf(app)?.own
  const [[day, time], setWhen] = useState(() => {
    const now = app?.own?.when ?? own?.when ?? 'fri 15:00'
    return (parseSchedule(now) ? now : 'fri 15:00').split(' ')
  })
  const [failed, setFailed] = useState(false)
  const enter = useStore((s) => s.enterOverlay)
  const exit = useStore((s) => s.exitOverlay)
  const card = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    enter()
    card.current?.querySelector<HTMLElement>('.uapp-make')?.focus()
    return () => {
      exit()
      before?.focus?.()
    }
  }, [enter, exit])
  if (!app || !own) return null
  const days = own.days === 'month' ? [1, 5, 10, 15, 20, 25, 28].map((n) => [`day-${n}`, `Each month on the ${n}${n === 1 ? 'st' : 'th'}`]) : own.days === 'week' ? [1, 2, 3, 4, 5, 6, 0].map((d) => [DAYS[d], `Every ${DAY_NAMES[d]}`]) : [['weekdays', 'Every workday'], ['daily', 'Every day']]
  return (
    <div className="sc-scrim" onMouseDown={(e) => e.target === e.currentTarget && closeOwnTime()}>
      <div
        ref={card}
        className="sc-modal appsp-sheet uapp-owntime"
        role="dialog"
        aria-modal="true"
        aria-labelledby="uapp-own-title"
        data-testid="own-time-sheet"
        // The person's yes: never an agent's that works this window (lib/agent-guard.ts).
        data-agent-off=""
        data-agent-pending=""
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation()
            closeOwnTime()
          }
          if (e.key !== 'Tab') return
          const all = [...card.current!.querySelectorAll<HTMLElement>('button:not(:disabled), select')]
          const at = all.indexOf(document.activeElement as HTMLElement)
          e.preventDefault()
          all[(at + (e.shiftKey ? -1 : 1) + all.length) % all.length]?.focus()
        }}
      >
        <h2 id="uapp-own-title">{own.offer}</h2>
        <p>{app.name} then does this by itself{isInboxApp(app) ? '' : ', in its own chat'}:</p>
        <blockquote>{own.job}</blockquote>
        <div className="uapp-when">
          <select aria-label="Day" value={day} onChange={(e) => setWhen([e.target.value, time])}>
            {days.map(([v, words]) => (
              <option key={v} value={v}>
                {words}
              </option>
            ))}
          </select>
          at
          <select aria-label="Time" value={time} onChange={(e) => setWhen([day, e.target.value])}>
            {(HOURS.includes(time) ? HOURS : [time, ...HOURS]).map((t) => (
              <option key={t} value={t}>
                {hourWords(t)}
              </option>
            ))}
          </select>
        </div>
        <ul>
          {isInboxApp(app) ? (
            <li>The reader is started without tools, to write drafts here. Nothing is saved in Mail and nothing is sent.</li>
          ) : (
            <>
              <li>It works with your current permission setting. With Full access it does not ask first.</li>
              <li>It is told to send, pay, post and delete nothing. What it puts in, you can take out with Undo.</li>
            </>
          )}
          <li>It works while Superagent is open. If it was closed then, it starts when you open it again.</li>
          <li>Each time uses some of your agent’s allowance, also when there is little to do.</li>
        </ul>
        {failed && <p className="appsp-error" role="alert">That did not work. Nothing was switched on.</p>}
        <div className="appsp-foot">
          <button className="uapp-cancel" onClick={closeOwnTime}>
            Cancel
          </button>
          <button
            className="uapp-make"
            onClick={() => void setOwnTime(id, `${day} ${time}`).then((ok) => (ok ? closeOwnTime() : setFailed(true)))}
          >
            {app.own?.on ? 'Change the time' : 'Switch it on'}
          </button>
        </div>
      </div>
    </div>
  )
}
