import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { scheduleWords } from '../../../../shared/app-schedule'
import {
  besides, GAP, headline, isOpen, needsYou, notReady, replyNote, unprovenNote,
  type Card, type InboxDid, type InboxState, type QuietKind, type Unanswered
} from '../../../../shared/inbox'
import type { UserApp } from '../../../../shared/user-apps'
import { showLocalMenu } from '../../lib/local-menu'
import { setAppSolo, setOwnTime, useUserApps } from '../../lib/user-apps'
import { useStore } from '../../state'
import './inbox.css'

/**
 * Inbox: who needs an answer, one card after the other. Drawn by this window and not by an app's
 * page, so its buttons are Superagent's own. Everything out of a mail is shown as plain text: no
 * link can be pressed, no picture is loaded.
 */
type Do = (work: Promise<InboxDid>) => Promise<boolean>
const api = (): typeof window.cove.inbox => window.cove.inbox

export function InboxView({ app, visible }: { app: UserApp; visible: boolean }): React.JSX.Element {
  const { id } = app
  const [st, setSt] = useState<InboxState | null>(null)
  const load = useCallback((): void => void api().state(id).then(setSt).catch(() => undefined), [id])
  useEffect(() => {
    if (!visible) return
    load()
    return api().on((a) => a === id && load())
  }, [id, visible, load])
  // Its work is here; the chat waits behind "Ask" until somebody wants it.
  useEffect(() => {
    const key = `inboxAlone:${id}`
    if (localStorage.getItem(key)) return
    localStorage.setItem(key, '1')
    setAppSolo(id, true)
  }, [id])
  return (
    <div className="ibx" data-testid="inbox" data-app-id={id}>
      <div className="ibx-in">{st && <Inside app={app} st={st} load={load} />}</div>
    </div>
  )
}

function Inside({ app, st, load }: { app: UserApp; st: InboxState; load: () => void }): React.JSX.Element {
  const [why, setWhy] = useState<string | null>(null)
  const [connecting, setConnecting] = useState(false)
  const did: Do = async (work) => {
    setWhy(null)
    const r = await work.catch((): InboxDid => ({ ok: false, why: 'That did not work. Try again.' }))
    if (!r.ok) setWhy(r.why)
    return r.ok
  }
  const read = (days?: number): void => void did(api().read(app.id, days ? { days } : {}))
  const connect = async (): Promise<void> => {
    setConnecting(true)
    setWhy(null)
    const s = await window.cove.mailConnect().catch(() => null)
    setConnecting(false)
    load()
    if (s?.connected) read()
    else setWhy(s?.error ?? 'Mail did not answer. Open Mail once, then try again.')
  }
  const error = why && (
    <p className="ibx-why" role="alert">
      {why}
    </p>
  )

  if (!st.supported)
    return (
      <Start title="Inbox needs a Mac for now" words="It reads Apple Mail, and that is only on the Mac. Mail from Outlook or Gmail in the browser is not something Inbox can read yet.">
        <p className="ibx-fine">Your drafts and cards from a Mac stay on that Mac.</p>
      </Start>
    )
  const denied = st.trouble?.why === 'mail-permission'
  if (!st.connected)
    return (
      <Start title="Connect Apple Mail to begin" words="Then Inbox tells you who needs an answer, and has it written.">
        <button className="ibx-go" disabled={connecting} onClick={() => void connect()}>
          {connecting ? 'Say yes in the macOS question…' : 'Connect Apple Mail and read'}
        </button>
        {(why || denied) && (
          <p className="ibx-why" role="alert">
            {why ?? st.trouble?.text}{' '}
            <button className="ibx-link" onClick={() => void window.cove.mailPermissions()}>
              Open the macOS setting
            </button>
          </p>
        )}
        <Facts />
        <p className="ibx-fine">
          Connected, your agents in new chats can use Mail too. They ask before every send. Disconnect any time in Settings, Connections. Gmail and Outlook work once their account is in Apple Mail.
        </p>
      </Start>
    )
  if (st.run) return <Reading app={app} st={st} did={did} error={error} />
  const trouble = (st.trouble || st.lost) && (
    <>
      {st.lost && (
        <div className="ibx-trouble" role="alert" data-testid="inbox-lost">
          <p>Your earlier cards could not be opened, so Inbox started without them. Their file is kept on this Mac, and nothing was written over it. Mail itself is not touched.</p>
          <button className="ibx-quiet" onClick={() => void did(api().lostSeen(app.id))}>
            OK
          </button>
        </div>
      )}
      {st.trouble && <Trouble st={st} again={() => read()} />}
    </>
  )
  if (!st.done && !st.cards.length)
    return (
      <Start title="Who needs an answer?" words="I write drafts. You send.">
        {st.agent ? (
          <button className="ibx-go" onClick={() => read()}>
            Read my inbox
          </button>
        ) : (
          <button className="ibx-go" onClick={toAgents}>
            Sign in an agent first
          </button>
        )}
        {st.addresses.length > 0 && <p className="ibx-fine">{st.addresses.slice(0, 3).join(', ')}{st.addresses.length > 3 ? ` and ${st.addresses.length - 3} more` : ''}</p>}
        {!st.agent && <p className="ibx-fine">Inbox reads with Claude or Codex, whichever is signed in.</p>}
        {trouble}
        {error}
        <Facts />
      </Start>
    )
  return <Result app={app} st={st} did={did} read={read} error={error} trouble={trouble} />
}

const toAgents = (): void => void window.dispatchEvent(new CustomEvent('cove:open-settings', { detail: { section: 'agents' } }))

function Start({ title, words, children }: { title: string; words: string; children?: React.ReactNode }): React.JSX.Element {
  return (
    <div className="ibx-start" data-testid="inbox-start">
      <svg className="ibx-mark" viewBox="0 0 64 48" aria-hidden="true">
        <rect x="2" y="2" width="60" height="44" rx="9" />
        <path d="M5 9l22.500 18.500a7 7 0 0 0 9 0L59 9" />
      </svg>
      <h1>{title}</h1>
      <p className="ibx-lead">{words}</p>
      {children}
    </div>
  )
}
const Facts = (): React.JSX.Element => (
  <ul className="ibx-facts">
    <li>
      <b>Reads</b> the last 3 days, one mail at a time. Your agent sees the text of those mails.
    </li>
    <li>
      <b>Never</b> sends by itself, opens a link, moves or deletes a mail.
    </li>
    <li>
      <b>Keeps</b> its cards on this Mac, locked: who wrote, a line of the mail, and your draft. An open card goes after 45 days, or once its date has passed if that is later.
    </li>
    <li>
      <b>Asks</b> before every send, with the whole mail. That question stays in this app’s chat until you delete the chat, and a paired phone gets it too.
    </li>
  </ul>
)

// ---------- while it reads ----------

function Reading({ app, st, did, error }: { app: UserApp; st: InboxState; did: Do; error: React.ReactNode }): React.JSX.Element {
  const run = st.run!
  // What this round has found, newest last: the first ones show while the rest is still being read.
  const found = st.cards.filter((c) => isOpen(c) && c.kind !== 'later')
  const part = run.of ? run.read / run.of : 0
  return (
    <div className="ibx-reading" data-testid="inbox-reading">
      <h1>{run.of ? `Reading ${run.of} ${run.of === 1 ? 'mail' : 'mails'} since ${sinceWords(run.since)}` : 'Looking in your inbox'}</h1>
      <div className="ibx-meter" role="progressbar" aria-label="Mails read" aria-valuemin={0} aria-valuemax={run.of || 1} aria-valuenow={run.read}>
        <i style={{ transform: `scaleX(${part})` }} />
      </div>
      <div className="ibx-row">
        <p role="status" className="ibx-fine">
          {run.of ? `${run.read} of ${run.of}` : 'Asking Apple Mail…'}
        </p>
        <button className="ibx-quiet" onClick={() => void did(api().stop(app.id).then(() => ({ ok: true }) as const))}>
          Stop
        </button>
      </div>
      <ul className="ibx-names" aria-label="Being read now">
        {run.now.map((n, i) => (
          <li key={`${n}-${i}`}>
            <Face name={n} />
            <span>{n}</span>
            <i className="ibx-pulse" aria-hidden="true" />
          </li>
        ))}
      </ul>
      {found.length > 0 && (
        <>
          <h2>{headline(st.cards)} so far</h2>
          {besides(st.cards) && <p className="ibx-besides">{besides(st.cards)}</p>}
          <ul className="ibx-next">
            {found.map((c) => (
              <li key={c.id}>
                <Face name={c.from.name} />
                <p>
                  <b>{c.from.name}</b> {c.wants}
                </p>
                <small>{c.draft ? 'Draft ready' : LABEL[c.kind]}</small>
              </li>
            ))}
          </ul>
        </>
      )}
      {error}
    </div>
  )
}

function Trouble({ st, again }: { st: InboxState; again: () => void }): React.JSX.Element {
  const t = st.trouble!
  const half = st.done && st.done.read > 0 ? ` ${st.done.read} of ${st.done.of} mails are read, and what is here is safe.` : ''
  return (
    <div className="ibx-trouble" role="alert" data-why={t.why}>
      <p>
        {t.text}
        {half}
      </p>
      {t.why === 'signin' || t.why === 'limit' ? (
        <button className="ibx-quiet" onClick={toAgents}>
          {t.why === 'signin' ? 'Sign in' : 'Use another account'}
        </button>
      ) : t.why === 'mail-permission' ? (
        <button className="ibx-quiet" onClick={() => void window.cove.mailPermissions()}>
          Open the macOS setting
        </button>
      ) : null}
      <button className="ibx-quiet" onClick={again}>
        {half ? 'Carry on' : 'Try again'}
      </button>
    </div>
  )
}

// ---------- the result ----------

function Result({ app, st, did, read, error, trouble }: { app: UserApp; st: InboxState; did: Do; read: (days?: number) => void; error: React.ReactNode; trouble: React.ReactNode }): React.JSX.Element {
  const todo = useMemo(() => needsYou(st.cards), [st.cards])
  const [picked, setPicked] = useState<string | null>(null)
  const [last, setLast] = useState<{ id: string; text: string; undo: boolean } | null>(null)
  // A card on its way out stays in place until it is gone.
  const now = todo.find((c) => c.id === picked) ?? todo[0]
  const later = st.cards.filter((c) => isOpen(c) && c.kind === 'later')
  const waits = st.unanswered.filter(isOpen)
  const done = st.done
  // The next card comes up under the pointer: the second half of a double click is not for it.
  const came = useRef(0)
  useEffect(() => {
    came.current = Date.now()
  }, [now?.id])
  const early = (e: React.MouseEvent): void => {
    if (e.detail > 1 && Date.now() - came.current < 500) e.stopPropagation()
  }
  const dealt = async (id: string, work: Promise<InboxDid>, text: string, undo = false): Promise<void> => {
    // `undo`: only this mail was put away. The earlier ones under it are cards again.
    const under = undo ? (st.cards.find((c) => c.id === id)?.also?.length ?? 0) : 0
    if (!(await did(work))) return
    setPicked(null)
    setLast({ id, text: under ? `${text} The ${under === 1 ? 'mail' : `${under} mails`} before it ${under === 1 ? 'is' : 'are'} here again.` : text, undo })
  }
  // Mails nobody has read yet may hold somebody who waits: never "All answered" before that.
  const whole = !st.trouble && !done?.left
  const at = now ? todo.indexOf(now) + 1 : 0
  return (
    <div className="ibx-result" data-testid="inbox-result" onClickCapture={early}>
      <header>
        <h1>{whole || now ? headline(st.cards) : 'Not finished yet'}</h1>
        {besides(st.cards) && <p className="ibx-besides">{besides(st.cards)}</p>}
        <p className="ibx-fine" data-testid="inbox-read-line">
          {done && `Read ${done.read} ${done.read === 1 ? 'mail' : 'mails'} since ${sinceWords(done.since)}, ${done.own ? 'by itself ' : ''}at ${clock(done.at)}.`}{' '}
          <button className="ibx-link" onClick={() => read()}>
            Read again
          </button>
        </p>
      </header>
      {trouble}
      {!!done?.left && !st.trouble && (
        <div className="ibx-trouble">
          <p>{done.left} more {done.left === 1 ? 'mail is' : 'mails are'} not read yet{done.leftAuto ? `, ${done.leftAuto === done.left ? (done.left === 1 ? 'a newsletter or notice' : 'all newsletters and notices') : `at least ${done.leftAuto} of them newsletters and notices`}` : ''}.</p>
          <button className="ibx-quiet" onClick={() => read()}>
            Read them too
          </button>
        </div>
      )}
      {last && (
        <p className="ibx-last" role="status">
          {last.text}
          {last.undo && (
            <button className="ibx-link" onClick={() => void did(api().mark(app.id, last.id, 'open')).then((ok) => ok && (setPicked(last.id), setLast(null)))}>
              Undo
            </button>
          )}
        </p>
      )}
      {now ? (
        <>
          <OneCard key={now.id} app={app} st={st} card={now} did={did} dealt={dealt} place={todo.length > 1 ? `Card ${at} of ${todo.length}` : ''} />
          {error}
          {todo.length > 1 && (
            <ul className="ibx-next" aria-label="Next">
              {todo
                .filter((c) => c !== now)
                .map((c) => (
                  <li key={c.id}>
                    <button onClick={() => setPicked(c.id)}>
                      <Face name={c.from.name} />
                      <p>
                        <b>{c.from.name}</b> {c.wants}
                      </p>
                      <small className={c.kind}>{c.by ? dueWords(c.by) : c.kind === 'answer' ? waitWords(c.at) : LABEL[c.kind]}</small>
                    </button>
                  </li>
                ))}
            </ul>
          )}
        </>
      ) : (
        <div className="ibx-clear" data-testid="inbox-clear">
          {whole && (
            <svg viewBox="0 0 48 48" aria-hidden="true">
              <circle cx="24" cy="24" r="21" />
              <path d="M15 24.500l6.500 6.500L34 18" />
            </svg>
          )}
          <p>{!whole ? 'Nobody waits for you in the mails read so far.' : done?.read ? 'Nobody else is waiting for you.' : `Nothing new since ${sinceWords(done?.since ?? Date.now())}.`}</p>
          {whole && (
            <button className="ibx-quiet" onClick={() => read(7)}>
              Look back a week
            </button>
          )}
          {error}
        </div>
      )}
      <Morning app={app} />
      <div className="ibx-folds">
        {waits.length > 0 && (
          <Fold title={`Never answered you`} n={waits.length}>
            {waits.map((u) => (
              <Waiting key={u.id} app={app} st={st} u={u} did={did} dealt={dealt} />
            ))}
          </Fold>
        )}
        {later.length > 0 && (
          <Fold title="Can wait" n={later.length}>
            {later.map((c) => (
              <Line key={c.id} app={app} id={c.id} who={c.from.name} at={c.at} text={c.wants} notes={<Doubts app={app} st={st} card={c} did={did} />}>
                <button className="ibx-quiet" onClick={() => void did(api().rewrite(app.id, c.id, '', '')).then((ok) => ok && setPicked(c.id))} hidden={!!c.draft}>
                  {st.busy[c.id] ? 'Writing…' : 'Write an answer'}
                </button>
                <button className="ibx-quiet" onClick={() => void dealt(c.id, api().mark(app.id, c.id, 'done'), `Done: ${c.from.name}.`, true)}>
                  Done
                </button>
                {c.draft && <DraftBox app={app} st={st} card={c} did={did} dealt={dealt} />}
              </Line>
            ))}
          </Fold>
        )}
        {st.quiet.length > 0 && (
          <Fold title="Nothing to do" n={st.quiet.length} words={quietWords(st.quiet.map((q) => q.kind))}>
            {[...st.quiet].reverse().map((q) => (
              <p key={q.id} className="ibx-quietmail">
                <b>{q.who}</b>
                <span>{q.subject}</span>
                <small>{QUIET[q.kind][0]}</small>
              </p>
            ))}
          </Fold>
        )}
      </div>
      <Learned app={app} st={st} did={did} />
    </div>
  )
}

const LABEL: Record<Card['kind'], string> = { answer: 'Answer', todo: 'To do', warn: 'Careful', look: 'Look yourself', later: 'Can wait' }
const QUIET: Record<QuietKind, [string, string]> = { newsletter: ['newsletter', 'newsletters'], notice: ['notice', 'notices'], information: ['for information', 'for information'], answered: ['already answered', 'already answered'] }
const quietWords = (kinds: QuietKind[]): string =>
  (Object.keys(QUIET) as QuietKind[]).map((k) => [k, kinds.filter((x) => x === k).length] as const).filter(([, n]) => n).map(([k, n]) => `${n} ${QUIET[k][n === 1 ? 0 : 1]}`).join(', ')

type Dealt = (id: string, work: Promise<InboxDid>, text: string, undo?: boolean) => Promise<void>

function OneCard({ app, st, card: c, did, dealt, place }: { app: UserApp; st: InboxState; card: Card; did: Do; dealt: Dealt; place: string }): React.JSX.Element {
  const answer = c.kind === 'answer' || !!c.draft
  return (
    <article className={`ibx-card ${c.kind}`} data-testid="inbox-card" data-kind={c.kind}>
      <div className="ibx-who">
        <Face name={c.from.name} />
        <p>
          <b>{c.from.name}</b>
          <small>{c.from.address}</small>
        </p>
        <span className={c.by ? 'due' : ''}>{c.by ? dueWords(c.by) : waitWords(c.at)}</span>
      </div>
      <h2>{c.wants}</h2>
      <Earlier app={app} card={c} did={did} />
      {c.note && <p className={`ibx-note ${c.kind === 'warn' ? 'warn' : ''}`}>{c.note}</p>}
      <Doubts app={app} st={st} card={c} did={did} />
      <Proof app={app} card={c} />
      {answer ? (
        <DraftBox app={app} st={st} card={c} did={did} dealt={dealt} main />
      ) : (
        <div className="ibx-buttons">
          <button className="ibx-go small" onClick={() => void dealt(c.id, api().mark(app.id, c.id, 'done'), `Done: ${c.from.name}.`, true)}>
            Done
          </button>
          {c.kind !== 'warn' && (
            <button className="ibx-quiet" disabled={!!st.busy[c.id]} onClick={() => void did(api().rewrite(app.id, c.id, '', ''))}>
              {st.busy[c.id] === 'draft' ? 'Writing…' : 'Write an answer'}
            </button>
          )}
          <i />
          <button className="ibx-quiet" onClick={() => void dealt(c.id, api().mark(app.id, c.id, 'unimportant'), `Put away: ${c.from.name}.`, true)}>
            Not important
          </button>
        </div>
      )}
      {place && <small className="ibx-place">{place}</small>}
    </article>
  )
}

/** An answer wanted somewhere else, or a sender in doubt: said on every kind of card, and only the person changes where it goes. */
function Doubts({ app, st, card: c, did }: { app: UserApp; st: InboxState; card: Card; did: Do }): React.JSX.Element | null {
  const reply = replyNote(c)
  const unproven = unprovenNote(c)
  if (!reply && !unproven) return null
  const there = c.to !== c.from.address
  return (
    <>
      {unproven && <p className="ibx-note warn">{unproven}</p>}
      {reply && (
        <div className="ibx-note warn ibx-reply" data-testid="inbox-reply-to">
          <p>{reply}</p>
          {c.elsewhere?.length === 1 && c.kind !== 'warn' && (c.kind === 'answer' || c.draft) && (
            <button className="ibx-quiet" disabled={!!st.busy[c.id]} onClick={() => void did(api().answerThere(app.id, c.id, !there))}>
              {there ? 'Answer the sender' : 'Answer there instead'}
            </button>
          )}
        </div>
      )}
    </>
  )
}

/** Earlier mails of the same talk: what each wanted, and the draft it had. */
const EARLIER_SHOWN = 3
function Earlier({ app, card: c, did }: { app: UserApp; card: Card; did: Do }): React.JSX.Element | null {
  const [open, setOpen] = useState<string | null>(null)
  const [all, setAll] = useState(false)
  if (!c.also?.length) return null
  return (
    <div className="ibx-earlier" data-testid="inbox-earlier">
      {c.also.slice(0, all ? undefined : EARLIER_SHOWN).map((a) => (
        <div key={a.card.id}>
          <p className="ibx-also">
            Before that, {dayWords(a.at)}: {a.wants}{' '}
            <button className="ibx-link" aria-expanded={open === a.card.id} onClick={() => setOpen(open === a.card.id ? null : a.card.id)}>
              {open === a.card.id ? 'Hide its draft' : 'Its draft'}
            </button>
          </p>
          {open === a.card.id && (
            <div className="ibx-draft">
              {a.card.draft ? <Draft text={a.card.draft} question={a.card.fact?.question} /> : <p className="ibx-fine">No draft for this one yet.</p>}
              <div className="ibx-buttons">
                <button className="ibx-quiet" onClick={() => void did(api().apart(app.id, c.id, a.card.id))}>
                  Make it a card of its own
                </button>
              </div>
            </div>
          )}
        </div>
      ))}
      {!all && c.also.length > EARLIER_SHOWN && (
        <button className="ibx-link" onClick={() => setAll(true)}>
          {c.also.length - EARLIER_SHOWN} more before that
        </button>
      )}
    </div>
  )
}

/** The mail's own words that say so, and the whole mail behind them. */
function Proof({ app, card: c }: { app: UserApp; card: Card }): React.JSX.Element {
  const [mail, setMail] = useState<string | null>(null)
  const open = async (): Promise<void> => {
    if (mail !== null) return setMail(null)
    setMail('…')
    const r = await api().mail(app.id, c.id).catch(() => ({ why: 'Mail did not answer.' }))
    setMail('text' in r ? r.text : r.why)
  }
  return (
    <>
      <button className="ibx-proof" aria-expanded={mail !== null} onClick={() => void open()}>
        {c.proof && <q>{c.proof}</q>}
        <span>{mail === null ? `Show the mail: ${c.subject}` : 'Hide the mail'}</span>
      </button>
      {mail !== null && (
        <pre className="ibx-mail" tabIndex={0} aria-label="The mail as plain text">
          {mail}
        </pre>
      )}
    </>
  )
}

/** A draft and all that can be done with it: also for somebody who never answered. */
function DraftBox({ app, st, card: c, did, dealt, main }: { app: UserApp; st: InboxState; card: Card | Unanswered; did: Do; dealt: Dealt; main?: boolean }): React.JSX.Element {
  const [text, setText] = useState(c.draft ?? '')
  const [editing, setEditing] = useState(false)
  const [words, setWords] = useState('')
  const field = useRef<HTMLTextAreaElement>(null)
  useEffect(() => setText(c.draft ?? ''), [c.draft])
  useEffect(() => {
    if (editing) field.current?.focus()
  }, [editing])
  const fact = 'fact' in c ? c.fact : undefined
  const busy = st.busy[c.id]
  const wait = notReady(text, fact)
  const who = 'from' in c ? c.from.name : c.to.name
  const to = 'from' in c ? c.to : c.to.address
  // Reading starts by itself in the morning too, and takes this box away: what was being typed is kept.
  const typed = useRef<string | null>(null)
  typed.current = editing && text !== (c.draft ?? '') ? text : null
  useEffect(() => () => void (typed.current !== null && api().keep(app.id, c.id, typed.current)), [app.id, c.id])
  const change = async (w: string): Promise<void> => {
    setEditing(false)
    if (await did(api().rewrite(app.id, c.id, w, text))) setWords('')
  }
  const keep = (): void => {
    if (text !== (c.draft ?? '')) void did(api().keep(app.id, c.id, text))
  }
  return (
    <div className="ibx-draftbox">
      <div className={`ibx-draft${busy === 'draft' ? ' busy' : ''}`} data-testid="inbox-draft">
        <small>
          To {to} <em>{c.me && `from ${c.me}`}</em>
        </small>
        {editing ? (
          <textarea ref={field} aria-label="Your answer" value={text} onChange={(e) => setText(e.target.value)} onBlur={keep} onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), keep(), setEditing(false))} />
        ) : text ? (
          <Draft text={text} question={fact?.question} />
        ) : (
          <p className="ibx-fine">{busy === 'draft' ? 'Writing…' : 'No draft for this one yet.'}</p>
        )}
      </div>
      {fact && <Missing app={app} st={st} card={c as Card} did={did} />}
      <form
        className="ibx-change"
        onSubmit={(e) => {
          e.preventDefault()
          if (words.trim() && !busy) void change(words)
        }}
      >
        <input aria-label="Change the draft" placeholder={text ? 'Change it: “shorter”, “say no kindly”…' : 'What do you want to say?'} value={words} disabled={!!busy} onChange={(e) => setWords(e.target.value)} />
        {words.trim() ? (
          <button className="ibx-quiet" disabled={!!busy}>
            Change
          </button>
        ) : (
          text && ['Shorter', 'Say no kindly'].map((w) => (
              <button key={w} type="button" className="ibx-quiet" disabled={!!busy} onClick={() => void change(w)}>
                {w}
              </button>
            ))
        )}
      </form>
      <div className="ibx-buttons">
        <button className="ibx-go small" disabled={!!busy || !!wait} title={wait ?? 'You see the whole mail once more, and say yes there'} onClick={() => void dealt(c.id, api().send(app.id, c.id, text), `Sent to ${who}.`)}>
          {busy === 'send' ? 'Say yes on the card…' : 'Send…'}
        </button>
        <button className="ibx-quiet" disabled={!!busy || !!wait} title={wait ?? undefined} onClick={() => void dealt(c.id, api().save(app.id, c.id, text), `Saved in Mail’s Drafts: ${who}.`)}>
          {busy === 'save' ? 'Saving…' : 'Save to Drafts'}
        </button>
        <button className="ibx-quiet" disabled={!!busy} onMouseDown={(e) => e.preventDefault()} onClick={() => (editing ? (keep(), setEditing(false)) : setEditing(true))}>
          {editing ? 'Finished editing' : 'Edit'}
        </button>
        {main && (
          <>
            <i />
            <button className="ibx-quiet" disabled={!!busy} onClick={() => void dealt(c.id, api().mark(app.id, c.id, 'done'), `Done: ${who}.`, true)}>
              Done
            </button>
            <button className="ibx-quiet" disabled={!!busy} onClick={() => void dealt(c.id, api().mark(app.id, c.id, 'unimportant'), `Put away: ${who}.`, true)}>
              Not important
            </button>
          </>
        )}
      </div>
      {wait && text && !fact && <p className="ibx-fine">{wait}</p>}
    </div>
  )
}

/** The draft as it reads, with the missing piece marked. */
function Draft({ text, question }: { text: string; question?: string }): React.JSX.Element {
  const [a, ...rest] = text.split(GAP)
  return (
    <p className="ibx-words">
      {a}
      {rest.map((t, i) => (
        <span key={i}>
          <mark>{question ?? 'missing'}</mark>
          {t}
        </span>
      ))}
    </p>
  )
}

function Missing({ app, st, card: c, did }: { app: UserApp; st: InboxState; card: Card; did: Do }): React.JSX.Element {
  const f = c.fact!
  const tree = useStore((s) => s.tree)
  const mine = tree.flatMap((g) => g.workspaces).filter((w) => w.kind !== 'browser' && w.path && w.id !== '__desktop_chat__')
  const chosen = st.projects
  const look = (): void => void did(api().look(app.id, c.id))
  const choose = (e: React.MouseEvent<HTMLElement>): void => {
    const r = e.currentTarget.getBoundingClientRect()
    showLocalMenu(
      r.left,
      r.bottom + 4,
      mine.slice(0, 20).map((w) => ({ label: w.name, run: () => void did(api().setProjects(app.id, [w.path])).then((ok) => ok && look()) }))
    )
  }
  if (f.found)
    return (
      <div className="ibx-missing found" data-testid="inbox-found">
        <p>
          <b>Found in {f.found.project}</b>
          <small>{f.found.file}</small>
        </p>
        <q>{f.found.quote}</q>
        <p>
          Goes into the draft as: <mark>{f.found.text}</mark>
        </p>
        <div className="ibx-buttons">
          <button className="ibx-go small" onClick={() => void did(api().found(app.id, c.id, true))}>
            Use it
          </button>
          <button className="ibx-quiet" onClick={() => void did(api().found(app.id, c.id, false))}>
            Leave it out
          </button>
        </div>
      </div>
    )
  return (
    <div className="ibx-missing" data-testid="inbox-missing">
      <p>
        <b>One thing is missing:</b> {f.question}
        {f.nothing ? <small>{f.nothing} Edit the draft to fill it in.</small> : !!f.words?.length && <small>Searches for: {f.words.join(', ')}</small>}
      </p>
      <div className="ibx-buttons">
        {chosen.length > 0 && (
          <button className="ibx-quiet" disabled={!!st.busy[c.id]} onClick={look}>
            {st.busy[c.id] === 'look' ? 'Looking…' : `Look in ${chosen.map((p) => p.name).join(', ')}`}
          </button>
        )}
        {mine.length > 0 && (
          <button className="ibx-quiet" disabled={!!st.busy[c.id]} aria-haspopup="menu" onClick={choose}>
            {chosen.length ? 'Another project…' : 'Look in a project…'}
          </button>
        )}
      </div>
    </div>
  )
}

function Waiting({ app, st, u, did, dealt }: { app: UserApp; st: InboxState; u: Unanswered; did: Do; dealt: Dealt }): React.JSX.Element {
  return (
    <Line app={app} id={u.id} who={u.to.name} at={u.at} text={u.asked ? `You asked: “${u.asked}”` : u.subject}>
      {!u.draft && (
        <button className="ibx-quiet" disabled={!!st.busy[u.id]} onClick={() => void did(api().rewrite(app.id, u.id, '', ''))}>
          {st.busy[u.id] ? 'Writing…' : 'Write a reminder'}
        </button>
      )}
      <button className="ibx-quiet" onClick={() => void dealt(u.id, api().mark(app.id, u.id, 'done'), `Not waiting for ${u.to.name} any more.`, true)}>
        No longer waiting
      </button>
      {u.draft && <DraftBox app={app} st={st} card={u} did={did} dealt={dealt} />}
    </Line>
  )
}

function Line({ app, id, who, at, text, notes, children }: { app: UserApp; id: string; who: string; at: number; text: string; notes?: React.ReactNode; children: React.ReactNode }): React.JSX.Element {
  const [mail, setMail] = useState<string | null>(null)
  return (
    <div className="ibx-line">
      <Face name={who} />
      <div>
        <p>
          <b>{who}</b> <small>{dayWords(at)}</small>
        </p>
        <p>{text}</p>
        {notes}
        {mail !== null && <pre className="ibx-mail">{mail}</pre>}
        <div className="ibx-buttons">
          <button
            className="ibx-quiet"
            onClick={() => (mail !== null ? setMail(null) : void api().mail(app.id, id).then((r) => setMail('text' in r ? r.text : r.why)))}
          >
            {mail === null ? 'Show the mail' : 'Hide the mail'}
          </button>
          {children}
        </div>
      </div>
    </div>
  )
}

function Fold({ title, n, words, children }: { title: string; n: number; words?: string; children: React.ReactNode }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <section className="ibx-fold">
      <button aria-expanded={open} onClick={() => setOpen(!open)}>
        <svg viewBox="0 0 12 12" aria-hidden="true">
          <path d="M4 2.500L8 6l-4 3.500" />
        </svg>
        <b>{title}</b>
        <span>{n}</span>
        {words && <small>{words}</small>}
      </button>
      {open && <div>{children}</div>}
    </section>
  )
}

/** Only the person switches it on, on the sheet every ready app has. */
function Morning({ app }: { app: UserApp }): React.JSX.Element {
  const { own } = app
  const sheet = (): void => useUserApps.setState({ ownTime: app.id })
  return (
    <p className="ibx-morning">
      {own?.on ? (
        <>
          {own.missed ? `Last time it did not work: ${own.missed} ` : `Reads by itself: ${scheduleWords(own.when)}. `}
          <button className="ibx-link" onClick={sheet}>
            Change
          </button>
          <button className="ibx-link" onClick={() => void setOwnTime(app.id, null)}>
            Stop
          </button>
        </>
      ) : (
        <button className="ibx-link" onClick={sheet}>
          Have it ready every morning…
        </button>
      )}
    </p>
  )
}

function Learned({ app, st, did }: { app: UserApp; st: InboxState; did: Do }): React.JSX.Element | null {
  const { greeting, signOff, shorter } = st.style
  if (!greeting && !signOff && !shorter) return null
  return (
    <p className="ibx-learned">
      Learned from your own mails: {[greeting && `you open with “${greeting}”`, signOff && `close with “${signOff.replace('\n', ' ')}”`, shorter && 'like it short'].filter(Boolean).join(', ')}.{' '}
      <button className="ibx-link" onClick={() => void did(api().forgetStyle(app.id))}>
        Forget this
      </button>
    </p>
  )
}

// ---------- small things ----------

const HUES = [212, 262, 330, 14, 38, 152, 186]
function Face({ name }: { name: string }): React.JSX.Element {
  const letters = name.split(/\s+/).filter((w) => /^\p{L}/u.test(w))
  const two = letters.length > 1 ? [...letters[0]][0] + [...letters[letters.length - 1]][0] : ([...(letters[0] ?? name)][0] ?? '?')
  const hue = HUES[[...name].reduce((n, c) => n + c.codePointAt(0)!, 0) % HUES.length]
  return (
    <i className="ibx-face" style={{ '--h': hue } as React.CSSProperties} aria-hidden="true">
      {two.toUpperCase()}
    </i>
  )
}

const DAY = 86_400_000
const midnight = (t: number): number => new Date(t).setHours(0, 0, 0, 0)
const daysAgo = (t: number): number => Math.round((midnight(Date.now()) - midnight(t)) / DAY)
const clock = (t: number): string => new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
export function dayWords(t: number): string {
  const d = daysAgo(t)
  if (d <= 0) return 'today'
  if (d === 1) return 'yesterday'
  return d < 7 ? new Date(t).toLocaleDateString('en-GB', { weekday: 'long' }) : new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })
}
const sinceWords = (t: number): string => (daysAgo(t) <= 0 ? clock(t) : dayWords(t))
export function waitWords(t: number): string {
  const d = daysAgo(t)
  return d <= 0 ? `Since ${clock(t)}` : d === 1 ? 'Since yesterday' : `Waiting ${d} days`
}
export function dueWords(by: string): string {
  const [y, m, d] = by.split('-').map(Number)
  const n = -daysAgo(new Date(y, m - 1, d).getTime())
  if (n < 0) return n === -1 ? 'Was due yesterday' : `${-n} days overdue`
  if (n === 0) return 'Due today'
  if (n === 1) return 'Due tomorrow'
  return n < 7 ? `Due ${new Date(y, m - 1, d).toLocaleDateString('en-GB', { weekday: 'long' })}` : `Due ${new Date(y, m - 1, d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}`
}
