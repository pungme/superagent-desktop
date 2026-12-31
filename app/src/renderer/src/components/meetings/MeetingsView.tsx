import { useEffect, useRef, useState } from 'react'
import type { UserApp } from '../../../../shared/user-apps'
import { CALL_RIGHT, clock, lasted, SOUND_FILES, TELL_OTHERS, type MeetingHit, type MeetingRow, type MeetingsState } from '../../../../shared/meetings'
import { addSound, clearTrouble, loadMeetings, meetingNow, record, setPrefs, showMeeting, showRecording, stopRecording, useMeetings } from '../../lib/meetings'
import { RecordingPage } from './RecordingPage'
import { MeetingPage } from './MeetingPage'
import { CopyButton, Icon, Sheet, Trouble } from './bits'
import './meetings.css'

/** Meetings: record, read the minutes, find an old one. Drawn by Superagent itself, not in an app's locked view. */
export function MeetingsView({ app, visible }: { app: UserApp; visible: boolean }): React.JSX.Element {
  const { st, open, rec, recOpen } = useMeetings()
  const [over, setOver] = useState(false)
  useEffect(() => void loadMeetings(app.id), [app.id])
  useEffect(() => {
    if (!visible) return
    useMeetings.setState((s) => ({ shown: s.shown + 1 }))
    return () => useMeetings.setState((s) => ({ shown: s.shown - 1 }))
  }, [visible])
  return (
    <div
      className="mt"
      data-testid="meetings"
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files') || rec) return
        e.preventDefault()
        setOver(true)
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setOver(false)}
      onDrop={(e) => {
        setOver(false)
        const f = e.dataTransfer.files[0]
        if (!f || rec) return
        e.preventDefault()
        void addSound(app.id, f)
      }}
    >
      {!st ? null : rec && recOpen ? <RecordingPage /> : open ? <MeetingPage key={open} app={app.id} id={open} st={st} /> : <Home app={app.id} st={st} />}
      {over && (
        <div className="mt-drop">
          <span>Drop the recording to write its minutes</span>
        </div>
      )}
    </div>
  )
}

function Home({ app, st }: { app: string; st: MeetingsState }): React.JSX.Element {
  const { rec, starting, trouble } = useMeetings()
  const [now, setNow] = useState<string | null>(null)
  const [notes, setNotes] = useState<string | null>(null)
  const pick = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const look = (): void => void meetingNow().then(setNow)
    look()
    const t = setInterval(look, 60_000)
    return () => clearInterval(t)
  }, [])
  const rows = st.rows.filter((r) => r.id !== rec?.id)
  const { call } = st
  return (
    <div className="mt-scroll">
      <div className={`mt-home${rows.length ? '' : ' first'}`}>
        <section className="mt-hero">
          <h1>{now ?? 'Record a meeting'}</h1>
          <p className="mt-lead">Get the minutes, the to-dos and the follow-up mail.</p>
          {rec ? (
            <button className="mt-rec-now" onClick={() => showMeeting(rec.id)}>
              <i /> Recording, {clock(rec.seconds)}. Show it
            </button>
          ) : (
            <button
              className="mt-record"
              data-agent-off
              data-testid="meetings-record"
              disabled={starting}
              aria-label={now ? `Record “${now}”` : 'Record'}
              onClick={(e) => void record(e, app, { call: call.on, ...(now ? { title: now } : {}) })}
            >
              <span className="mt-record-dot" />
              <span>{starting ? 'One moment…' : 'Record'}</span>
            </button>
          )}
          {!rec && call.can && (
            <div className="mt-seg" role="radiogroup" aria-label="Where is the meeting?" data-agent-off>
              <button role="radio" aria-checked={!call.on} onClick={() => void setPrefs(app, { call: false })}>
                In the room
              </button>
              <button role="radio" aria-checked={call.on} onClick={() => void setPrefs(app, { call: true })}>
                On a call
              </button>
            </div>
          )}
          {!rec && call.on && <p className="mt-small mt-right">Hears you and the others. The first time, macOS asks to record this Mac’s sound. {CALL_RIGHT}</p>}
          {trouble && <Trouble {...trouble} onClose={clearTrouble} />}
          <div className="mt-ways">
            <button disabled={starting || !!rec} onClick={() => (/Mac/.test(navigator.platform) ? void addSound(app, null) : pick.current?.click())}>
              <Icon is="wave" /> Use a recording…
            </button>
            <button onClick={() => setNotes('')}>
              <Icon is="text" /> Paste notes…
            </button>
            {st.langs.length > 1 && (
              <label className="mt-lang">
                <Icon is="globe" />
                <select value={st.lang} aria-label="Language of the meeting" onChange={(e) => void setPrefs(app, { lang: e.target.value })}>
                  {st.langs.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                      {l.ready ? '' : ' (downloads once)'}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <input ref={pick} type="file" hidden accept={SOUND_FILES.map((x) => `.${x}`).join(',')} onChange={(e) => e.target.files?.[0] && void addSound(app, e.target.files[0])} />
          </div>
        </section>
        {!rows.length && <Sample />}
        {!!rows.length && <Past app={app} st={st} rows={rows} />}
        <footer className="mt-foot">
          <p className="mt-tell">
            <span>Tell the others first:</span> “{TELL_OTHERS}” <CopyButton text={TELL_OTHERS} quiet />
          </p>
          <p>
            The sound stays on this {/Mac/.test(navigator.platform) ? 'Mac' : 'computer'}. For the minutes, the words go to {st.agent ? (st.agents.find((a) => a.id === st.agent)?.name ?? 'your agent') : 'your own agent'}.{' '}
            <button className="mt-link" onClick={() => void window.cove.meetings.folder(app)}>
              Show where recordings are kept
            </button>
          </p>
        </footer>
      </div>
      {notes !== null && <Notes app={app} close={() => setNotes(null)} />}
    </div>
  )
}

/** What comes out of it, before there is one: marked as an example, and it cannot be pressed. */
function Sample(): React.JSX.Element {
  return (
    <section className="mt-sample" aria-label="An example of minutes">
      <span className="mt-sample-tag">Example</span>
      <h3>Autumn menu</h3>
      <p>The new menu starts on 1 October. Two dishes are still being tested.</p>
      <ul>
        <li className="d">
          <Icon is="check" /> Pumpkin soup stays, the risotto goes <time>4:12</time>
        </li>
        <li className="t">
          <Icon is="circle" /> Order the new plates <b>Mara</b> <b>by Friday</b> <time>9:40</time>
        </li>
        <li className="q">
          <Icon is="ask" /> Who prints the cards? <time>12:05</time>
        </li>
      </ul>
    </section>
  )
}

const dayOf = (at: number): string => {
  const d = new Date(at)
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 864e5)
  if (days === 0) return 'Today'
  if (days === 1) return 'Yesterday'
  if (days < 7 && days > 0) return d.toLocaleDateString('en-GB', { weekday: 'long' })
  return d.toLocaleDateString('en-GB', { month: 'long', ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) })
}
const TODOS = 3

function Past({ app, st, rows }: { app: string; st: MeetingsState; rows: MeetingRow[] }): React.JSX.Element {
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<MeetingHit[] | null>(null)
  const [all, setAll] = useState(false)
  useEffect(() => {
    if (!q.trim()) return setHits(null)
    let on = true
    const t = setTimeout(() => void window.cove.meetings.search(app, q).then((h) => on && setHits(h)), 120)
    return () => {
      on = false
      clearTimeout(t)
    }
  }, [q, app, st])
  const groups: { day: string; rows: MeetingRow[] }[] = []
  for (const r of rows) {
    const day = dayOf(r.startedAt)
    if (groups.at(-1)?.day === day) groups.at(-1)!.rows.push(r)
    else groups.push({ day, rows: [r] })
  }
  const todos = all ? st.todos : st.todos.slice(0, TODOS)
  return (
    <>
      <label className="mt-search">
        <Icon is="search" />
        <input value={q} placeholder="Search everything that was said" onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && q && (e.stopPropagation(), setQ(''))} />
        {q && (
          <button aria-label="Clear" onClick={() => setQ('')}>
            ×
          </button>
        )}
      </label>
      {hits ? (
        <section className="mt-list" data-testid="meetings-hits">
          {!hits.length && <p className="mt-none">Nobody said “{q.trim()}”.</p>}
          {hits.map((h, i) => (
            <button key={i} className="mt-hit" onClick={() => showMeeting(h.id, h.line ?? null)}>
              <b>{h.title}</b>
              <small>{dayOf(h.startedAt)}</small>
              <span>
                <Marked text={h.text} q={q} />
              </span>
            </button>
          ))}
        </section>
      ) : (
        <>
          {!!st.todos.length && (
            <section className="mt-open">
              <h2>Still to do</h2>
              {todos.map((t) => (
                <div key={t.meeting + t.id} className="mt-todo-row">
                  <button className="mt-tick" aria-label={`Done: ${t.text}`} onClick={() => void window.cove.meetings.point(app, t.meeting, 'todos', t.id, { done: true })} />
                  <button className="mt-todo-text" onClick={() => showMeeting(t.meeting, t.at[0])}>
                    <span>{t.text}</span>
                    <small>{[t.who, t.due, t.title].filter(Boolean).join(' · ')}</small>
                  </button>
                </div>
              ))}
              {st.todos.length > TODOS && (
                <button className="mt-link" onClick={() => setAll(!all)}>
                  {all ? 'Show fewer' : `Show all ${st.todos.length}`}
                </button>
              )}
            </section>
          )}
          <section className="mt-list" data-testid="meetings-past">
            {groups.map((g) => (
              <div key={g.day + g.rows[0].id}>
                <h2>{g.day}</h2>
                {g.rows.map((r) => (
                  <Row key={r.id} r={r} />
                ))}
              </div>
            ))}
          </section>
        </>
      )}
    </>
  )
}

function Row({ r }: { r: MeetingRow }): React.JSX.Element {
  const p = useMeetings((s) => s.progress[r.id])
  const at = new Date(r.startedAt)
  const busy = r.step === 'words' || r.step === 'minutes'
  return (
    <button className="mt-row" onClick={() => showMeeting(r.id)}>
      <span className="mt-row-main">
        <b>{r.title}</b>
        <span className={r.problem ? 'warn' : ''}>
          {busy ? (r.step === 'words' ? `Writing out the words${p?.step === 'words' && p.part ? `, ${Math.round(p.part * 100)}%` : '…'}` : 'Writing the minutes…') : (r.problem?.text ?? r.line)}
        </span>
      </span>
      <span className="mt-row-side">
        <span>{[r.source === 'notes' ? 'Notes' : lasted(r.seconds), at.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })].join(' · ')}</span>
        {r.open > 0 && <em>{r.open} to do</em>}
      </span>
    </button>
  )
}

function Marked({ text, q }: { text: string; q: string }): React.JSX.Element {
  const i = text.toLowerCase().indexOf(q.trim().toLowerCase())
  if (i < 0) return <>{text}</>
  const n = q.trim().length
  return (
    <>
      {text.slice(0, i)}
      <mark>{text.slice(i, i + n)}</mark>
      {text.slice(i + n)}
    </>
  )
}

function Notes({ app, close }: { app: string; close: () => void }): React.JSX.Element {
  const [text, setText] = useState('')
  const go = async (): Promise<void> => {
    const id = await window.cove.meetings.notes(app, text)
    close()
    if (id) showMeeting(id)
  }
  return (
    <Sheet title="Paste your notes" close={close}>
      <textarea autoFocus value={text} placeholder="Notes, or a transcript from somewhere else" onChange={(e) => setText(e.target.value)} />
      <div className="mt-sheet-foot">
        <button onClick={close}>Cancel</button>
        <button className="go" disabled={!text.trim()} onClick={() => void go()}>
          Write the minutes
        </button>
      </div>
    </Sheet>
  )
}

/** Seen from anywhere else in the window while a meeting is recorded. */
export function MeetingPill(): React.JSX.Element | null {
  const { rec, shown, recOpen } = useMeetings()
  if (!rec || (shown > 0 && recOpen)) return null
  return (
    <div className="mt-pill" role="status" data-testid="meeting-pill">
      <i />
      <button onClick={showRecording} title="Show the recording">
        Recording <time>{clock(rec.seconds)}</time>
      </button>
      <button className="stop" data-agent-off onClick={() => void stopRecording()}>
        Stop
      </button>
    </div>
  )
}
