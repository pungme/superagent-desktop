import { Fragment, useCallback, useEffect, useId, useRef, useState } from 'react'
import type { GuardrailAsk } from '../../../preload'
import type { KeyAskView, KeyCheck, KeyItemView, ShortRows } from '../../../shared/keys'
import { CLICK_HELP, isPointerClick } from '../lib/key-use'
import { onAnswered, onUnanswered } from '../lib/permission-answered'
import { Answers } from './Answers'
import './key-card.css'

/**
 * The box an agent opens when it needs a key (main/keys.ts): the person pastes it or drops its file,
 * the agent hears "saved" or "declined". What was pasted is held in a plain variable of this card, not
 * in the page, not in the app's state and not in anything saved: the card only says that it is there.
 * Closing the app loses it, and the box comes back empty.
 */

/** What a row shows of the key it holds: how it came, never how much of it there is. */
type Held = { how: 'typed' | 'pasted' } | { how: 'file'; name: string; path: string }

export function KeyCard({
  ask,
  agentName,
  more,
  inside = false,
  boxRef
}: {
  ask: GuardrailAsk
  agentName: string
  /** Drawn inside the card of decisions. */
  inside?: boolean
  /** Boxes that wait behind this one. */
  more: number
  boxRef?: React.Ref<HTMLDivElement>
}): React.JSX.Element | null {
  const id = ask.requestId
  const [view, setView] = useState<KeyAskView | null>(null)
  const [held, setHeld] = useState<Record<string, Held>>({})
  const [ticked, setTicked] = useState<Record<string, boolean>>({})
  const [trash, setTrash] = useState<Record<string, boolean>>({})
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const values = useRef(new Map<string, string>())

  useEffect(() => {
    let live = true
    const kept = values.current
    void window.cove.keysView(id).then((v) => live && setView(v))
    return () => {
      live = false
      kept.clear()
    }
  }, [id])

  const hold = useCallback((item: string, text: string, how: Held | null) => {
    if (how && text) values.current.set(item, text)
    else values.current.delete(item)
    setErrors((e) => ({ ...e, [item]: '' }))
    setHeld((h) => {
      const next = { ...h }
      if (how && text) next[item] = how
      else delete next[item]
      return next
    })
  }, [])

  const takeFile = useCallback(
    async (item: string, file: File | undefined) => {
      if (!file) return
      const fail = (why: string): void => setErrors((e) => ({ ...e, [item]: why }))
      if (file.size > 256 * 1024) return fail('That file is too big for a key (256 KB at most).')
      const text = await file.text().catch(() => null)
      if (text === null) return fail('That file could not be read.')
      if (!text.trim()) return fail('That file is empty.')
      if (text.includes('\u0000') || text.includes('\ufffd'))
        return fail('That is not a text file.')
      hold(item, text, { how: 'file', name: file.name, path: window.cove.getPathForFile(file) })
    },
    [hold]
  )

  if (!view) return null
  const given = view.items.filter((i) => held[i.id])
  const tick = (i: KeyItemView, c: KeyCheck): string => `${i.id}:${c}`
  const ready =
    given.length > 0 &&
    given.every((i) => !i.blocked && i.checks.every((c) => ticked[tick(i, c.code)]))

  const save = async (): Promise<void> => {
    if (!ready || busy) return
    setBusy(true)
    setError('')
    const r = await window.cove
      .keysAnswer(id, {
        values: given.map((i) => ({ id: i.id, text: values.current.get(i.id) ?? '' })),
        confirmed: given.flatMap((i) =>
          i.checks.filter((c) => ticked[tick(i, c.code)]).map((c) => ({ id: i.id, code: c.code }))
        ),
        trash: given.flatMap((i) => {
          const h = held[i.id]
          return h.how === 'file' && trash[i.id] && h.path ? [h.path] : []
        })
      })
      .catch(() => ({ ok: false as const, error: 'It could not be saved. Try again.' }))
    setBusy(false)
    if (r.ok) {
      values.current.clear()
      return
    }
    setError(('error' in r && r.error) || '')
    if ('errors' in r) setErrors(r.errors ?? {})
    if ('view' in r && r.view) {
      setView(r.view)
      const left = new Set(r.view.items.map((i) => i.id))
      for (const k of values.current.keys()) if (!left.has(k)) values.current.delete(k)
      setHeld((h) => Object.fromEntries(Object.entries(h).filter(([k]) => left.has(k))))
      // Places are looked at again on every Save: an old tick is not a yes to what is there now.
      setTicked({})
    }
  }

  const one = view.items.length === 1
  return (
    <div
      ref={boxRef}
      className={`easy-guard key-card${inside ? ' inside' : ''}`}
      role="dialog"
      aria-modal="false"
      aria-label="Paste a key"
      data-testid="key-card"
      data-agent-off=""
      data-agent-pending=""
      // A key file dropped anywhere on the card is this card's, never the message's.
      onDragOver={(e) => {
        e.preventDefault()
        e.stopPropagation()
      }}
      onDrop={(e) => {
        e.preventDefault()
        e.stopPropagation()
        if (one) void takeFile(view.items[0].id, e.dataTransfer.files[0])
      }}
    >
      <div className="easy-guard-head">
        <KeyGlyph />
        <strong>
          {agentName} needs {one ? 'a key' : `${view.items.length} keys`}
        </strong>
        {view.chatTitle && (
          <span className="key-from" title={view.chatTitle}>
            {view.chatTitle}
          </span>
        )}
      </div>
      <p className="easy-guard-why">{view.reason}</p>

      <div className="key-items">
        {view.items.map((i) => (
          <KeyRow
            key={i.id}
            item={i}
            held={held[i.id]}
            error={errors[i.id]}
            ticked={(c) => !!ticked[tick(i, c)]}
            onTick={(c, v) => setTicked((t) => ({ ...t, [tick(i, c)]: v }))}
            trash={!!trash[i.id]}
            onTrash={(v) => setTrash((t) => ({ ...t, [i.id]: v }))}
            onText={(t, how) => hold(i.id, t, t ? { how } : null)}
            onFile={(f) => void takeFile(i.id, f)}
            onSave={() => void save()}
          />
        ))}
      </div>

      {error && (
        <p className="key-error" role="alert">
          {error}
        </p>
      )}
      <div className="easy-guard-actions">
        <button
          className="easy-guard-deny"
          data-testid="key-cancel"
          disabled={busy}
          onClick={() => void window.cove.keysCancel(id)}
        >
          Cancel
        </button>
        {more > 0 && <span className="key-more">{more} more after this</span>}
        {!one && more === 0 && <span className="key-more">Leave one empty to skip it</span>}
        <div className="easy-guard-spacer" />
        <button
          className="easy-guard-trust"
          data-testid="key-save"
          disabled={!ready || busy}
          onClick={() => void save()}
        >
          {busy ? 'Saving…' : 'Save'}
        </button>
      </div>
    </div>
  )
}

function KeyRow({
  item,
  held,
  error,
  ticked,
  onTick,
  trash,
  onTrash,
  onText,
  onFile,
  onSave
}: {
  item: KeyItemView
  held?: Held
  error?: string
  ticked: (c: KeyCheck) => boolean
  onTick: (c: KeyCheck, v: boolean) => void
  trash: boolean
  onTrash: (v: boolean) => void
  onText: (text: string, how: 'typed' | 'pasted') => void
  onFile: (f: File | undefined) => void
  onSave: () => void
}): React.JSX.Element {
  const picker = useRef<HTMLInputElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const typing = !held || held.how === 'typed'
  return (
    <section className="key-item" data-testid="key-item">
      <label className="key-name" htmlFor={`key-${item.id}`}>
        {item.name}
        {item.kind === 'variable' && <code>{item.variable}</code>}
      </label>
      <div
        className={`key-field${over ? ' over' : ''}`}
        onDragEnter={() => setOver(true)}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault()
          e.stopPropagation()
          setOver(false)
          onFile(e.dataTransfer.files[0])
        }}
      >
        {typing ? (
          <input
            ref={field}
            id={`key-${item.id}`}
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder="Paste the key, or drop its file here"
            data-testid="key-input"
            disabled={!!item.blocked}
            // A password field takes one line only: a pasted key, a whole file or not, is held by the
            // card instead, and the field never has it.
            onPaste={(e) => {
              e.preventDefault()
              const f = e.clipboardData.files[0]
              if (f) return onFile(f)
              const t = e.clipboardData.getData('text/plain')
              if (!t.trim()) return
              if (field.current) field.current.value = ''
              onText(t, 'pasted')
            }}
            onChange={(e) => onText(e.target.value, 'typed')}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) onSave()
            }}
          />
        ) : (
          <span className="key-held" data-testid="key-held">
            <CheckGlyph />
            <span>{held.how === 'file' ? held.name : 'Pasted, hidden'}</span>
          </span>
        )}
        {typing ? (
          <button type="button" disabled={!!item.blocked} onClick={() => picker.current?.click()}>
            Choose file…
          </button>
        ) : (
          <button type="button" data-testid="key-clear" onClick={() => onText('', 'typed')}>
            Remove
          </button>
        )}
        <input
          ref={picker}
          type="file"
          hidden
          data-testid="key-file"
          onChange={(e) => {
            onFile(e.target.files?.[0])
            e.target.value = ''
          }}
        />
      </div>

      {item.kind === 'kept' ? (
        <p className="key-where">
          Superagent keeps it encrypted on this Mac. Agents can use it only in commands you allow,
          and it tries to hide it in what they read back.
        </p>
      ) : (
        <>
          <p className="key-where">
            Goes to <code data-testid="key-path">{item.path}</code>
          </p>
          <p className="key-where key-warn" data-testid="key-file-warning">
            Agents on this Mac can read this file, so they could see the key.
          </p>
        </>
      )}
      {item.notes.map((n) => (
        <p key={n} className="key-where">
          {n}
        </p>
      ))}
      {item.checks.map((c) => (
        <label key={c.code} className="key-check">
          <input
            type="checkbox"
            checked={ticked(c.code)}
            data-testid={`key-check-${c.code}`}
            onChange={(e) => onTick(c.code, e.target.checked)}
          />
          {c.text}
        </label>
      ))}
      {held?.how === 'file' && (
        <label className="key-check">
          <input
            type="checkbox"
            checked={trash}
            data-testid="key-trash"
            onChange={(e) => onTrash(e.target.checked)}
          />
          Move the original to the Trash once saved. Agents can read it where it is now.
        </label>
      )}
      {(item.blocked || error) && (
        <p className="key-error" role="alert" data-testid="key-error">
          {item.blocked ?? error}
        </p>
      )}
    </section>
  )
}

/** A card that just came up takes no yes yet: the click may have been meant for what was there before. */
const SETTLE_MS = 500

/**
 * "Claude wants to use the key …", the same card wherever it shows: the agent's chat, its Conductor card
 * and the strip above Main's message box. A few lines (shared/keys.ts `shortUse`), with the exact command
 * and the whole note under "Details". The warning for this command always shows. A yes is a press of the
 * mouse on a button here (isPointerClick): no key and no script gives it. It counts once the end of the
 * command was in view, and only on buttons that kept their place for a moment, counted anew after any answer.
 */
export function KeyUseCard({
  ask,
  agentName,
  who,
  tools,
  inside = false,
  answered,
  onAnswer,
  boxRef
}: {
  ask: GuardrailAsk
  agentName: string
  /** Who asks, when the card is not in that agent's own chat. */
  who?: React.ReactNode
  /** More at the end of the title's line ("+2 more", "Open"). */
  tools?: React.ReactNode
  /** Drawn inside another card: no box of its own. */
  inside?: boolean
  /** It was answered: this in place of the buttons. */
  answered?: React.ReactNode
  /** `always`: from now on, for exactly this command; `hour`: for the next hour, in this conversation. */
  onAnswer: (yes: boolean, how?: 'always' | 'hour') => void
  boxRef?: React.Ref<HTMLDivElement>
}): React.JSX.Element {
  const [first, ...rest] = ask.preview.split('\n')
  const short = ask.card?.short
  const [open, setOpen] = useState(!short)
  // The end of the command was in view. Folding it again takes nothing back.
  const [seen, setSeen] = useState(false)
  const [below, setBelow] = useState(false)
  const [settled, setSettled] = useState(false)
  const [help, setHelp] = useState(false)
  /** The line over the buttons was needed: its place stays when it goes, so nothing moves under the pointer. */
  const [gated, setGated] = useState(!!short?.cut)
  const gateId = useId()
  const scroll = useRef<HTMLDivElement>(null)
  /** Opened by a key: the button is gone then, and the keyboard goes on in the text it opened. */
  const byKey = useRef(false)
  const body = useRef<HTMLDivElement>(null)
  const bar = useRef<HTMLDivElement>(null)
  const place = useRef<{ x: number; y: number; since: number } | null>(null)
  const steady = useCallback((): boolean => {
    const r = bar.current?.getBoundingClientRect()
    if (!r) return false
    const p = place.current
    const now = performance.now()
    if (!p || Math.abs(p.x - r.x) > 2 || Math.abs(p.y - r.y) > 2)
      place.current = { x: r.x, y: r.y, since: now }
    return now - place.current!.since >= SETTLE_MS
  }, [])
  useEffect(() => {
    const again = (): void => {
      place.current = null
      setSettled(false)
    }
    const t = setInterval(() => setSettled(steady()), 100)
    const off = [onAnswered(again), onUnanswered(again)]
    return () => {
      clearInterval(t)
      off.forEach((f) => f())
    }
  }, [steady])
  const whole = open || !short?.cut
  // Text around the key: where it runs stands on a line of its own, under the command.
  const apart = !open && !!short && !short.rows
  useEffect(() => {
    if (seen || !whole) return
    const look = (): void => {
      const pre = body.current?.querySelector('[data-key-end]')?.getBoundingClientRect()
      if (!pre?.height) return
      // Every box that cuts it off, the decision card's own too. The whole last line (17 px) stands in all of them:
      // one that was only scrolled past, or is still under an edge, was not seen.
      const cut = [body.current!, body.current!.querySelector('.key-scroll'), body.current!.closest('.dec-pane')]
        .flatMap((x) => (x ? [x.getBoundingClientRect()] : []))
      const there =
        pre.bottom <= Math.min(...cut.map((r) => r.bottom), window.innerHeight) + 2 &&
        pre.bottom - 17 >= Math.max(...cut.map((r) => r.top), 0) - 2
      setBelow(!there)
      if (there) setSeen(true)
      else setGated(true)
    }
    look()
    const t = setInterval(look, 100)
    return () => clearInterval(t)
  }, [seen, whole])
  useEffect(() => {
    if (open && byKey.current) scroll.current?.focus({ preventScroll: true })
    byKey.current = false
  }, [open])
  const yes = (e: React.MouseEvent, how?: 'always' | 'hour'): void => {
    e.stopPropagation()
    if (!isPointerClick({ isTrusted: e.nativeEvent.isTrusted, detail: e.detail })) {
      if (e.nativeEvent.isTrusted) setHelp(true)
      return
    }
    // Measured once more: the card may have moved under the pointer since the last look.
    if (settled && seen && steady() && !answered) onAnswer(true, how)
  }
  const locked = !seen && (!whole || below)
  const wait = !locked
    ? undefined
    : whole
      ? 'Scroll to the end of the command first'
      : 'Show all of the command first'
  return (
    <div
      ref={boxRef}
      className={`easy-guard key-card key-use${inside ? ' inside' : ''}${locked ? '' : ' seen'}`}
      role="alertdialog"
      aria-modal="false"
      aria-label="Use a key?"
      data-testid="key-use"
      data-agent-off=""
      data-agent-pending=""
    >
      <div className="easy-guard-head">
        <KeyGlyph />
        <strong>
          {who ?? agentName} wants to {first.replace(/^Use/, 'use').replace(/ in:$/, '')}
        </strong>
        {tools}
      </div>
      <div className="key-use-body" ref={body}>
        {/* The agent's claim, quoted as its own words: plain text, and never Superagent speaking. */}
        <p className="key-says" data-testid="key-use-says">
          <span>{agentName} says:</span> <q>{ask.card?.says}</q>
        </p>
        {/* The end that must be seen before a yes: with "Runs in …" under the command, that line. */}
        <div className="key-what">
          {/* Opened, everything scrolls in this one box, a whole number of lines tall. */}
          <div
            ref={scroll}
            className={open ? 'key-scroll' : undefined}
            data-testid="key-use-scroll"
            {...(open ? { tabIndex: 0, role: 'group', 'aria-label': 'The whole command' } : {})}
          >
            {!open && short?.rows ? (
              <UseRows rows={short.rows} />
            ) : (
              <pre data-testid="key-use-what" data-key-end={apart ? undefined : ''}>
                {open || !short ? rest.join('\n') : short.what}
              </pre>
            )}
            {open && (
              <div className="key-more-text" data-testid="key-use-details">
                <p>{ask.card?.note}</p>
                {ask.card?.always && <p data-testid="key-use-always-note">{ask.card.always}</p>}
                {ask.card?.hour && <p data-testid="key-use-hour-note">{ask.card.hour}</p>}
              </div>
            )}
          </div>
          {apart && (
            <p className="key-place" data-testid="key-use-where" data-key-end="">
              {short?.where}
            </p>
          )}
        </div>
      </div>
      {short && (
        <div className="key-warns">
          <p className={short.code ? 'code' : ''} data-testid="key-use-warn">
            {short.warn}{' '}
            {(whole || seen) && (
              <button
                type="button"
                className="key-details"
                aria-expanded={open}
                data-testid="key-use-more"
                onClick={(e) => {
                  e.stopPropagation()
                  setOpen(!open)
                }}
              >
                {open ? 'Less' : 'Details'}
              </button>
            )}
          </p>
          {ask.why && <p data-testid="key-use-why">{ask.why}</p>}
          {/* How far an Always goes is read before it is pressed. */}
          {short.always && <p data-testid="key-use-always-short">{short.always}</p>}
          {/* …and why there is none, without a click, as on a saved login's card. */}
          {ask.card?.noAlways && <p data-testid="key-use-no-always">{ask.card.noAlways}</p>}
          {short.hour && <p data-testid="key-use-hour-short">{short.hour}</p>}
        </div>
      )}
      {help && (
        <p className="key-help" role="status" data-testid="key-use-help">
          {CLICK_HELP}
        </p>
      )}
      {/* Why there is no yes yet, and the one step to it. The button only opens the text. It stands on the left, over
          Deny: never where an Allow is. */}
      {gated && !answered && (
        <div className="key-gate" data-testid="key-use-gate">
          {locked && !whole && (
            <button
              type="button"
              className="key-gate-open"
              data-testid="key-use-more"
              aria-describedby={gateId}
              onClick={(e) => {
                e.stopPropagation()
                byKey.current = e.detail === 0
                setOpen(true)
              }}
            >
              Show all of the command
            </button>
          )}
          <span id={gateId} role="status" data-testid={locked && whole ? 'key-use-scroll-hint' : 'key-use-gate-why'}>
            {!locked ? '' : whole ? 'Scroll to the end of the command to allow.' : 'See all of it before you allow.'}
          </span>
        </div>
      )}
      {answered}
      <div className="easy-guard-actions" ref={bar} hidden={!!answered}>
        <Answers
          no={
            <button
              className="easy-guard-deny"
              data-testid="key-use-deny"
              onClick={(e) => {
                e.stopPropagation()
                onAnswer(false)
              }}
            >
              Deny
            </button>
          }
          wider={
            <>
              {ask.card?.always && (
                <button
                  className="easy-guard-once"
                  data-testid="key-use-always"
                  disabled={!settled || !seen}
                  title={wait}
                  aria-describedby={locked ? gateId : undefined}
                  onClick={(e) => yes(e, 'always')}
                >
                  Always allow
                </button>
              )}
              {ask.card?.hour && (
                <button
                  className="easy-guard-once"
                  data-testid="key-use-hour"
                  disabled={!settled || !seen}
                  title={wait}
                  aria-describedby={locked ? gateId : undefined}
                  onClick={(e) => yes(e, 'hour')}
                >
                  Allow for 1 hour
                </button>
              )}
            </>
          }
          yes={
            <button
              className="easy-guard-trust"
              data-testid="key-use-once"
              disabled={!settled || !seen}
              title={wait}
                  aria-describedby={locked ? gateId : undefined}
              onClick={(e) => yes(e)}
            >
              Allow once
            </button>
          }
        />
      </div>
    </div>
  )
}

/** Which program, what it runs, where, and how it gets the key: a line each, nothing left out. */
function UseRows({ rows }: { rows: ShortRows }): React.JSX.Element {
  return (
    <dl className="key-rows" data-testid="key-use-what" data-key-end="">
      {rows.commands.map((c, i) => (
        <Fragment key={i}>
          <dt>Program</dt>
          <dd data-testid="key-use-program">
            <code>{c.program}</code>
            {c.home && (
              <span className="key-home" data-testid="key-use-home">
                In your home folder: an agent could have put it there.
              </span>
            )}
          </dd>
          {c.runs && (
            <>
              <dt>Runs</dt>
              <dd>
                <code>{c.runs}</code>
              </dd>
            </>
          )}
        </Fragment>
      ))}
      <dt>In</dt>
      <dd data-testid="key-use-where">
        {rows.folder === 'an empty folder' ? rows.folder : <code>{rows.folder}</code>}
      </dd>
      <dt>Key as</dt>
      <dd>{rows.as.join(', ')}</dd>
    </dl>
  )
}

export function KeyGlyph(): React.JSX.Element {
  return (
    <svg className="key-glyph" width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
      <circle cx="5.5" cy="10.5" r="3" stroke="currentColor" strokeWidth="1.5" />
      <path
        d="M7.7 8.3 13.5 2.5M11.5 4.5l1.8 1.8M10 6l1.3 1.3"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  )
}

function CheckGlyph(): React.JSX.Element {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path
        d="M3.5 8.5 6.5 11.5 12.5 4.5"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
