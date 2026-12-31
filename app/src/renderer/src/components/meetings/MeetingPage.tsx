import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  clock, lasted, minutesText,
  type Line, type Meeting, type MeetingsState, type Minutes, type MinutesItem, type MinutesList
} from '../../../../shared/meetings'
import { loadMeetings, setPrefs, showMeeting, useMeetings } from '../../lib/meetings'
import { showLocalMenu } from '../../lib/local-menu'
import { CopyButton, Icon, Trouble } from './bits'
import { MailSheet, SendSheet } from './sheets'

type Play = { at: number; on: boolean; ready: boolean }

export function MeetingPage({ app, id, st }: { app: string; id: string; st: MeetingsState }): React.JSX.Element {
  const doc = useMeetings((s) => (s.doc?.meeting.id === id ? s.doc : null))
  const goTo = useMeetings((s) => s.goTo)
  const part = useMeetings((s) => (s.part?.id === id ? s.part : null))
  const progress = useMeetings((s) => s.progress[id])
  const trouble = useMeetings((s) => s.trouble)
  const audio = useRef<HTMLAudioElement>(null)
  const [play, setPlay] = useState<Play>({ at: 0, on: false, ready: false })
  const [lit, setLit] = useState<number[]>([])
  const [side, setSide] = useState<'minutes' | 'words'>('minutes')
  const [mail, setMail] = useState(false)
  const [send, setSend] = useState<{ item: MinutesItem; to: 'board' | 'agent' } | null>(null)
  const words = useRef<HTMLDivElement>(null)
  const m = doc?.meeting
  const lines = doc?.lines
  const hasSound = !!m?.sound && m.step !== 'words'

  useEffect(() => {
    if (!hasSound) return
    let url = ''
    let on = true
    void window.cove.meetings.sound(app, id).then((s) => {
      if (!on || !s || !audio.current) return
      url = URL.createObjectURL(new Blob([s.bytes as BlobPart], { type: s.type }))
      audio.current.src = url
      setPlay((p) => ({ ...p, ready: true }))
    })
    return () => {
      on = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [app, id, hasSound])

  const reveal = useCallback((at: number[]): void => {
    setLit(at)
    setSide('words')
    requestAnimationFrame(() => words.current?.querySelector(`[data-n="${at[0]}"]`)?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }))
  }, [])
  const hear = useCallback((s: number): void => {
    const a = audio.current
    if (!a?.src) return
    a.currentTime = Math.max(0, s - 0.3)
    void a.play().catch(() => {})
  }, [])
  /** A point opens its moment: the words light up and the sound plays from there. */
  const prove = useCallback(
    (at: number[]): void => {
      reveal(at)
      const l = lines?.[at[0]]
      if (l && l.to > 0) hear(l.from)
    },
    [reveal, hear, lines]
  )
  const jump = useCallback((n: number, l: Line): void => {
    setLit([n])
    if (l.to > 0) hear(l.from)
  }, [hear])
  useEffect(() => {
    if (goTo === null || !lines) return
    useMeetings.setState({ goTo: null })
    reveal([goTo])
  }, [goTo, lines, reveal])

  const saying = useMemo(() => {
    if (!lines || (!play.on && !play.at)) return -1
    let [lo, hi] = [0, lines.length - 1]
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (lines[mid].from <= play.at + 0.35) lo = mid
      else hi = mid - 1
    }
    return lines[lo]?.to > 0 ? lo : -1
  }, [lines, play.at, play.on])

  if (!m || !lines) return <div className="mt-page" />
  const busy = m.step === 'words' || m.step === 'minutes'
  const agent = st.agents.find((a) => a.id === (m.by ?? st.agent))?.name ?? 'Your agent'
  const other = st.agents.find((a) => a.ready && a.id !== (m.agent ?? st.agent))
  const minutes = m.minutes && !(m.step === 'minutes') ? m.minutes : part?.minutes
  const point = (list: MinutesList, item: string, set: Partial<MinutesItem> | null): void => void window.cove.meetings.point(app, id, list, item, set)
  const fix = async (what: 'words' | 'minutes', who?: 'claude' | 'codex'): Promise<void> => {
    await window.cove.meetings.again(app, id, what, who)
    void loadMeetings(app)
  }

  return (
    <div className={`mt-page show-${side}`} data-testid="meeting-page">
      <header className="mt-head">
        <button className="mt-back" onClick={() => showMeeting(null)}>
          ‹ All meetings
        </button>
        <div className="mt-head-row">
          <div className="mt-title">
            <input
              key={part?.title || m.title}
              defaultValue={busy && part?.title && m.titleBy !== 'person' ? part.title : m.title}
              aria-label="Title"
              maxLength={90}
              onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
              onBlur={(e) => e.target.value.trim() && e.target.value !== m.title && !busy && void window.cove.meetings.rename(app, id, e.target.value)}
            />
            <p>
              {new Date(m.startedAt).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}
              {m.seconds > 0 && `, ${new Date(m.startedAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })} · ${lasted(m.seconds)}`}
              {m.source === 'notes' && ' · from notes'}
              {m.by && ` · written by ${agent}${m.account ? ` (${m.account})` : ''}`}
            </p>
          </div>
          {m.minutes && !busy && (
            <div className="mt-acts">
              <button className="mt-bt go" onClick={() => setMail(true)}>
                <Icon is="mail" /> Write the follow-up mail
              </button>
              <CopyButton text={minutesText(m)} />
              <button className="mt-bt" onClick={() => void window.cove.meetings.pdf(app, id)}>
                PDF…
              </button>
            </div>
          )}
          <button
            className="mt-bt icon"
            aria-label="More"
            aria-haspopup="menu"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect()
              showLocalMenu(r.left, r.bottom + 4, [
                { label: 'Write the minutes again', enabled: !busy && lines.length > 0, run: () => void fix('minutes') },
                { label: 'Show in Finder', run: () => void window.cove.meetings.folder(app, id) },
                { label: 'Delete…', enabled: !busy || m.step === 'minutes', run: () => void window.cove.meetings.remove(app, id).then((gone) => gone && showMeeting(null)) }
              ])
            }}
          >
            <Icon is="more" />
          </button>
        </div>
        {busy && <Working m={m} lines={lines.length} progress={progress} agent={agent} />}
        {trouble && <Trouble {...trouble} onClose={() => useMeetings.setState({ trouble: null })} />}
        {m.problem && (
          <Trouble text={m.problem.text}>
            {m.problem.fix === 'words' && (
              <button className="mt-bt go" onClick={() => void fix('words')}>
                Try again
              </button>
            )}
            {m.problem.fix === 'minutes' && (
              <button className="mt-bt go" onClick={() => void fix('minutes')}>
                {m.cut ? 'Write the minutes' : 'Try again'}
              </button>
            )}
            {(m.problem.fix === 'agent' || (m.problem.fix === 'minutes' && !m.cut)) && other && (
              <button className="mt-bt" data-agent-off onClick={() => void setPrefs(app, { agent: other.id }).then(() => fix('minutes', other.id))}>
                Use {other.name}
              </button>
            )}
            {m.problem.fix === 'agent' && (
              <>
                <button className="mt-bt go" onClick={() => window.dispatchEvent(new CustomEvent('cove:open-settings', { detail: { section: 'agents' } }))}>
                  Sign in
                </button>
                <button className="mt-bt" onClick={() => void fix('minutes')}>
                  Try again
                </button>
              </>
            )}
          </Trouble>
        )}
        <div className="mt-tabs" role="tablist">
          <button role="tab" aria-selected={side === 'minutes'} onClick={() => setSide('minutes')}>
            Minutes
          </button>
          <button role="tab" aria-selected={side === 'words'} onClick={() => setSide('words')}>
            {m.source === 'notes' ? 'Notes' : 'Transcript'}
          </button>
        </div>
      </header>
      <div className="mt-cols">
        <div className="mt-minutes" data-testid="meeting-minutes" aria-busy={busy}>
          {minutes ? (
            <MinutesBody m={m} x={minutes} lines={lines} live={!!part && busy} prove={prove} point={point} send={(item, to) => setSend({ item, to })} />
          ) : (
            <p className="mt-none">{busy ? 'The minutes come here, part by part. You can read the transcript already.' : 'No minutes yet.'}</p>
          )}
        </div>
        <div className="mt-words" ref={words} data-testid="meeting-words">
          {!lines.length && <p className="mt-none">{m.unread ? 'The transcript could not be read.' : busy ? 'The words appear here as they are written out.' : 'No words were heard.'}</p>}
          <Words lines={lines} lit={lit} saying={saying} jump={jump} notes={m.source === 'notes'} />
        </div>
      </div>
      {hasSound && (
        <footer className="mt-player">
          <audio
            ref={audio}
            preload="metadata"
            onTimeUpdate={(e) => setPlay((p) => ({ ...p, at: (e.target as HTMLAudioElement).currentTime }))}
            onSeeked={(e) => setPlay((p) => ({ ...p, at: (e.target as HTMLAudioElement).currentTime }))}
            onPlay={() => setPlay((p) => ({ ...p, on: true }))}
            onPause={() => setPlay((p) => ({ ...p, on: false }))}
          />
          <button className="mt-play" aria-label={play.on ? 'Pause' : 'Play'} disabled={!play.ready} onClick={() => (play.on ? audio.current?.pause() : void audio.current?.play())}>
            <Icon is={play.on ? 'pause' : 'play'} />
          </button>
          <time>{clock(play.at)}</time>
          <Picture m={m} lines={lines} at={play.at} seek={hear} prove={prove} />
          <time>{clock(m.seconds)}</time>
        </footer>
      )}
      {mail && <MailSheet app={app} m={m} close={() => setMail(false)} />}
      {send && <SendSheet app={app} m={m} {...send} close={() => setSend(null)} />}
    </div>
  )
}

/** What happens now, by name, and how far it is. */
function Working({ m, lines, progress, agent }: { m: Meeting; lines: number; progress?: { step: string; part?: number }; agent: string }): React.JSX.Element {
  const words = m.step === 'words'
  const model = words && progress?.step === 'model'
  const part = words ? (progress?.part ?? (m.seconds ? m.heardTo / m.seconds : 0)) : 1
  return (
    <div className="mt-working" role="status" data-testid="meeting-working">
      <p className={words ? 'on' : 'done'}>
        <i>{!words && <Icon is="check" />}</i>
        {model ? `Getting the speech engine, once. ${Math.round(part * 100)}%` : words ? (m.seconds ? `Writing out the words: ${clock(part * m.seconds)} of ${clock(m.seconds)}` : 'Opening the file') : m.source === 'notes' ? 'Your notes are in' : `${lines} lines written out`}
      </p>
      <p className={words ? '' : 'on'}>
        <i />
        {words ? 'Then the minutes' : `${agent} is reading them and writing the minutes`}
      </p>
      {words && (
        <span className="mt-bar">
          <span style={{ width: `${Math.max(2, Math.min(100, part * 100))}%` }} />
        </span>
      )}
    </div>
  )
}

function MinutesBody(p: {
  m: Meeting
  x: Minutes
  lines: Line[]
  live: boolean
  prove: (at: number[]) => void
  point: (list: MinutesList, item: string, set: Partial<MinutesItem> | null) => void
  send: (i: MinutesItem, to: 'board' | 'agent') => void
}): React.JSX.Element {
  const { x, lines, live, prove, point } = p
  const when = (i: MinutesItem): string | null => (lines[i.at[0]]?.to > 0 ? clock(lines[i.at[0]].from) : null)
  const Moment = ({ i }: { i: MinutesItem }): React.JSX.Element => (
    <button className="mt-moment" title={lines[i.at[0]]?.text} aria-label="Show where this was said" onClick={() => prove(i.at)}>
      {when(i) ?? 'Where'}
    </button>
  )
  const Unclear = ({ i }: { i: MinutesItem }): React.JSX.Element | null => (i.unclear ? <em className="mt-unclear">unclear, check it</em> : null)
  const list = (name: string, k: 'decisions' | 'questions', icon: 'check' | 'ask'): React.JSX.Element | null =>
    x[k].length ? (
      <section className={`mt-sec ${k}`}>
        <h2>{name}</h2>
        {x[k].map((i, n) => (
          <div key={live ? n : i.id} className="mt-item">
            <Icon is={icon} />
            <button className="mt-item-text" onClick={() => prove(i.at)}>
              {i.text} <Unclear i={i} />
            </button>
            {!live && (
              <button className="mt-x" aria-label={`Remove: ${i.text}`} title="Remove" onClick={() => point(k, i.id, null)}>
                ×
              </button>
            )}
            <Moment i={i} />
          </div>
        ))}
      </section>
    ) : null
  const none = !x.decisions.length && !x.todos.length && !x.questions.length
  return (
    <>
      {!!x.summary.length && (
        <p className="mt-recap">
          {x.summary.map((i, n) => (
            <button key={live ? n : i.id} disabled={!i.at.length} title={i.at.length ? 'Show where this was said' : undefined} onClick={() => prove(i.at)}>
              {i.text}{' '}
            </button>
          ))}
        </p>
      )}
      {list('Decisions', 'decisions', 'check')}
      {!!x.todos.length && (
        <section className="mt-sec todos">
          <h2>To do</h2>
          {x.todos.map((i, n) => (
            <div key={live ? n : i.id} className={`mt-item${i.done ? ' done' : ''}`}>
              <button className="mt-tick" aria-label={i.done ? `Not done: ${i.text}` : `Done: ${i.text}`} aria-pressed={!!i.done} disabled={live} onClick={() => point('todos', i.id, { done: !i.done })}>
                {i.done && <Icon is="check" />}
              </button>
              <div className="mt-item-body">
                <button className="mt-item-text" onClick={() => prove(i.at)}>
                  {i.text} <Unclear i={i} />
                </button>
                <div className="mt-facts">
                  <Who i={i} live={live} save={(who) => point('todos', i.id, { who })} />
                  {i.due && <span>{i.due}</span>}
                  {i.went ? (
                    <span className="went">{i.went.kind === 'board' ? `On the board of ${i.went.name}` : `With an agent in ${i.went.name}`}</span>
                  ) : (
                    !live && (
                      <span className="mt-give">
                        <button onClick={() => p.send(i, 'board')}>
                          <Icon is="board" /> Add to a board
                        </button>
                        <button onClick={() => p.send(i, 'agent')}>
                          <Icon is="agent" /> Give to an agent
                        </button>
                      </span>
                    )
                  )}
                </div>
              </div>
              {!live && (
                <button className="mt-x" aria-label={`Remove: ${i.text}`} title="Remove" onClick={() => point('todos', i.id, null)}>
                  ×
                </button>
              )}
              <Moment i={i} />
            </div>
          ))}
        </section>
      )}
      {list('Open questions', 'questions', 'ask')}
      {!live && none && <p className="mt-none">Nothing was decided and nobody took anything on.</p>}
      {live && <p className="mt-more-coming">Writing…</p>}
      {!live && x.dropped > 0 && (
        <p className="mt-small">
          {x.dropped === 1 ? 'One point was' : `${x.dropped} points were`} left out: nobody said {x.dropped === 1 ? 'it' : 'them'} in these words.
        </p>
      )}
    </>
  )
}

/** Who takes it: the name that was said, or plainly that none was. The person can put one in. */
function Who({ i, live, save }: { i: MinutesItem; live: boolean; save: (who: string) => void }): React.JSX.Element {
  const [edit, setEdit] = useState(false)
  if (edit)
    return (
      <input
        className="mt-who-in"
        autoFocus
        defaultValue={i.who ?? ''}
        placeholder="Name"
        aria-label="Who does it"
        maxLength={60}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'Escape') {
            e.stopPropagation()
            e.currentTarget.value = i.who ?? ''
            setEdit(false)
          }
        }}
        onBlur={(e) => {
          setEdit(false)
          if (e.target.value.trim() !== (i.who ?? '')) save(e.target.value.trim())
        }}
      />
    )
  return (
    <button className={`mt-who${i.who ? '' : ' none'}`} disabled={live} title="Change who does it" onClick={() => setEdit(true)}>
      {i.who || 'Owner not said'}
    </button>
  )
}

const Words = memo(function Words({ lines, lit, saying, jump, notes }: { lines: Line[]; lit: number[]; saying: number; jump: (n: number, l: Line) => void; notes: boolean }) {
  const on = new Set(lit)
  return (
    <>
      {lines.map((l, n) => (
        <Said key={n} n={n} l={l} lit={on.has(n)} now={n === saying} jump={jump} notes={notes} turn={!!l.side && l.side !== lines[n - 1]?.side} />
      ))}
    </>
  )
})
const Said = memo(function Said({ n, l, lit, now, jump, notes, turn }: { n: number; l: Line; lit: boolean; now: boolean; jump: (n: number, l: Line) => void; notes: boolean; turn: boolean }) {
  return (
    <>
      {turn && <h4>{l.side === 'here' ? 'You' : 'The others'}</h4>}
      <button data-n={n} className={`mt-said${lit ? ' lit' : ''}${now ? ' now' : ''}`} onClick={() => jump(n, l)}>
        {!notes && <time>{clock(l.from)}</time>}
        <span>{l.text}</span>
      </button>
    </>
  )
})

/** The whole meeting in one line: how loud it was, and where something was settled. */
function Picture({ m, lines, at, seek, prove }: { m: Meeting; lines: Line[]; at: number; seek: (s: number) => void; prove: (at: number[]) => void }): React.JSX.Element {
  const w = 1000
  const bars = useMemo(() => {
    const src = m.levels.length ? m.levels : [0]
    const n = Math.min(160, src.length)
    return Array.from({ length: n }, (_, i) => {
      const cut = src.slice(Math.floor((i * src.length) / n), Math.max(Math.floor((i * src.length) / n) + 1, Math.floor(((i + 1) * src.length) / n)))
      return Math.max(...cut)
    })
  }, [m.levels])
  const x = m.minutes
  const marks = x ? (['decisions', 'todos', 'questions'] as const).flatMap((k) => x[k].flatMap((i) => (lines[i.at[0]] ? [{ k, i, s: lines[i.at[0]].from }] : []))) : []
  const done = m.seconds ? at / m.seconds : 0
  return (
    <div
      className="mt-picture"
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect()
        seek(((e.clientX - r.left) / r.width) * m.seconds + 0.3)
      }}
    >
      <svg viewBox={`0 0 ${w} 40`} preserveAspectRatio="none" aria-hidden="true">
        {bars.map((v, i) => {
          const h = Math.max(2, ((v - 10) / 80) * 40)
          return <rect key={i} className={i / bars.length < done ? 'past' : ''} x={(i * w) / bars.length} y={20 - h / 2} width={(w / bars.length) * 0.6} height={h} />
        })}
      </svg>
      {marks.map(({ k, i, s }) => (
        <button
          key={i.id}
          className={`mt-mark ${k}`}
          style={{ left: `${m.seconds ? (s / m.seconds) * 100 : 0}%` }}
          title={i.text}
          aria-label={`${clock(s)}: ${i.text}`}
          onClick={(e) => {
            e.stopPropagation()
            prove(i.at)
          }}
        />
      ))}
    </div>
  )
}
