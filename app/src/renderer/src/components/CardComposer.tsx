import { FieldMic } from './FieldMic'
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { composerKey, type CardImage } from '../lib/card-composer'
import { useInputHistory } from '../lib/input-history'
import './card-composer.css'

/** What was just sent from this card, shown under the details until the agent's tail has it. */
export type CardSent = { id: string; text: string; pics: number; at: number; queued: boolean }

/** Drafts survive the card collapsing, re-rendering or the list re-sorting (never the app). */
const drafts = new Map<string, string>()

const MAX_PICS = 6
const MAX_BYTES = 8 * 1024 * 1024

/**
 * A one-line composer at the bottom of an expanded agent card: write to the agent without opening
 * it. It sends through the same path a phone and the dot use (`conductor:send` → `sendToChat`),
 * which writes to the running agent, so a message sent mid-turn waits for that turn like the
 * agent's own composer. Enter sends, Shift+Enter is a new line, Esc lets go of the keys; pictures
 * paste and drop in. Its own state only: typing never renders the list.
 */
export const CardComposer = memo(function CardComposer({
  chatId,
  label,
  busy,
  onSent,
  onFocusChange
}: {
  chatId: string
  /** "#182", or the title when the agent has no number. */
  label: string
  /** The agent is in a turn: a message waits for it. */
  busy: boolean
  onSent: (chatId: string, m: CardSent) => void
  /** The composer took or let go of the keys (the list holds this card's place meanwhile). */
  onFocusChange?: (chatId: string, on: boolean) => void
}): React.JSX.Element {
  const [text, setText] = useState(() => drafts.get(chatId) ?? '')
  const [pics, setPics] = useState<CardImage[]>([])
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [over, setOver] = useState(false)
  const ref = useRef<HTMLTextAreaElement>(null)

  // One line that grows to about four, then scrolls.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 4 * 18 + 10)}px`
  }, [text])

  const history = useInputHistory(chatId, () => [])
  const setDraft = (v: string): void => {
    setText(v)
    if (v) drafts.set(chatId, v)
    else drafts.delete(chatId)
  }

  const add = (files: Iterable<File>): void => {
    for (const f of files) {
      if (!f.type.startsWith('image/')) continue
      if (f.size > MAX_BYTES) {
        setError('That picture is over 8 MB.')
        continue
      }
      const r = new FileReader()
      r.onload = (): void => {
        const url = String(r.result)
        setPics((p) =>
          p.length >= MAX_PICS ? p : [...p, { mediaType: f.type, data: url.split(',')[1] ?? '', url }]
        )
      }
      r.readAsDataURL(f)
    }
  }

  const send = async (): Promise<void> => {
    const t = text.trim()
    if ((!t && pics.length === 0) || sending) return
    setSending(true)
    setError('')
    const images = pics.map(({ mediaType, data }) => ({ mediaType, data }))
    const r = await window.cove.conductorSend(chatId, t, images)
    setSending(false)
    if (!r.ok) {
      setError(r.error === 'not a session' ? 'This agent is no longer under the Conductor.' : 'Not sent. Try again.')
      return
    }
    onSent(chatId, {
      id: `${Date.now()}`,
      text: t,
      pics: images.length,
      at: Date.now(),
      queued: busy
    })
    history.record(t)
    setDraft('')
    setPics([])
    ref.current?.focus()
  }

  const stop = (e: React.SyntheticEvent): void => e.stopPropagation()
  // Unmounted with the keys (the card collapsed, the agent closed): its place is let go.
  useEffect(() => () => onFocusChange?.(chatId, false), [chatId, onFocusChange])

  return (
    <div
      className={`cc${over ? ' over' : ''}${busy ? ' busy' : ''}`}
      data-testid="card-composer"
      onClick={stop}
      onMouseDown={stop}
      onDoubleClick={stop}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        e.stopPropagation()
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return
        e.preventDefault()
        e.stopPropagation()
        setOver(false)
        add(e.dataTransfer.files)
        ref.current?.focus()
      }}
    >
      {pics.length > 0 && (
        <div className="cc-pics">
          {pics.map((p, i) => (
            <span key={i} className="cc-pic">
              <img src={p.url} alt="" />
              <button
                aria-label="Remove picture"
                title="Remove"
                onClick={() => setPics((all) => all.filter((_, j) => j !== i))}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="cc-row">
        <textarea
          ref={ref}
          rows={1}
          value={text}
          placeholder={`Message ${label}…`}
          aria-label={`Message ${label}`}
          data-testid="card-composer-input"
          data-keytip="Earlier messages"
          data-keytip-keys="↑|↓"
          data-keytip-hint="Walk through what you sent before (⌃P / ⌃N from an empty box) · Esc brings your draft back"
          onChange={(e) => {
            history.edited()
            setDraft(e.target.value)
          }}
          onFocus={() => onFocusChange?.(chatId, true)}
          onBlur={() => onFocusChange?.(chatId, false)}
          onPaste={(e) => {
            const files = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'))
            if (!files.length) return
            e.preventDefault()
            add(files)
          }}
          onKeyDown={(e) => {
            if (
              history.onKey(e, (t, caret) => {
                const el = e.currentTarget
                setDraft(t)
                requestAnimationFrame(() => {
                  const at = caret === 'start' ? 0 : t.length
                  el.setSelectionRange(at, at)
                })
              })
            )
              return
            const k = composerKey(e)
            if (k === 'send') {
              e.preventDefault()
              void send()
            } else if (k === 'blur') {
              e.preventDefault()
              e.currentTarget.blur()
            }
            // Keys typed here are the composer's: never the list's shortcuts.
            e.stopPropagation()
          }}
        />
        <FieldMic field={() => ref.current} setValue={setDraft} />
        <button
          className="cc-send"
          aria-label="Send"
          title={busy ? 'Send (waits for its current turn)' : 'Send'}
          data-testid="card-composer-send"
          disabled={sending || (!text.trim() && pics.length === 0)}
          onClick={() => void send()}
        >
          <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
            <path
              d="M8 13V3.5M3.8 7.5 8 3.3l4.2 4.2"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      </div>
      {(error || busy) && (
        <p className={`cc-hint${error ? ' err' : ''}`} data-testid="card-composer-hint">
          {error || 'Working · a message waits for its turn to end'}
        </p>
      )}
    </div>
  )
})
