import { useState } from 'react'
import type { ChoiceSpec } from './assistantSegments'
import { shownHint } from '../../../shared/ask-block'
import { norm, settledLine, type AskVia, type AskView } from '../../../shared/ask-link'
import { putAskView, useAskView, type AskReq } from '../lib/ask-views'
import { splitLinks } from '../../../shared/link-open'
import './ask-settled.css'

/** A question's words with its web addresses clickable (they open beside the chat: lib/link-clicks.ts). */
export function LinkText({ text }: { text: string }): React.JSX.Element {
  return (
    <>
      {splitLinks(text).map((p, i) =>
        p.href ? (
          <a key={i} href={p.href} target="_blank" rel="noreferrer">
            {p.text}
          </a>
        ) : (
          p.text
        )
      )}
    </>
  )
}

/** The line a settled question leaves behind: the choice that was made. */
export function ChoicesAnswered({ text }: { text: string }): React.JSX.Element {
  return (
    <div className="easy-choices answered" data-testid="choices-answered">
      <span className="easy-choices-check">✓</span>
      {text}
    </div>
  )
}

/** The picture over each option; `tall`: they are phone screens or sheets, so more fit side by side. */
export interface OptionMedia {
  of: (index: number) => React.ReactNode
  tall: boolean
}

export function Choices({
  spec,
  onAnswer,
  other,
  media,
  head,
  optionMedia
}: {
  /** Drawn where the question stands, with the question in it (PlainQuestion). */
  head?: React.ReactNode
  /** What goes above the question: the pictures the agent showed with it (AskImages). */
  media?: React.ReactNode
  /** Each option's own picture (AskOptionImages): it stands over its button, and never answers. */
  optionMedia?: OptionMedia
  /** Offer an "Other…" free-text answer under the options (used where there is no composer). */
  other?: boolean
  spec: ChoiceSpec
  /** `question`: what was asked, so an answer to an older question can say which. */
  onAnswer: (text: string, question?: string) => void
}): React.JSX.Element {
  const multiple = !!spec.multiple
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [answered, setAnswered] = useState<string | null>(null)
  const [otherOpen, setOtherOpen] = useState(false)
  const [otherText, setOtherText] = useState('')

  if (answered !== null)
    return media ? (
      <div className="easy-choices answered with-media" data-testid="choices-answered">
        {media}
        <span className="easy-choices-check">✓</span>
        {answered}
      </div>
    ) : (
      <ChoicesAnswered text={answered} />
    )

  const toggle = (label: string): void =>
    setPicked((prev) => {
      const next = new Set(prev)
      if (next.has(label)) next.delete(label)
      else next.add(label)
      return next
    })

  const sendMulti = (): void => {
    const ans = spec.options.filter((o) => picked.has(o.label)).map((o) => o.label)
    if (otherOpen && otherText.trim()) ans.push(otherText.trim())
    if (!ans.length) return
    setAnswered(ans.join(', '))
    onAnswer(ans.join(', '), spec.question)
  }

  return (
    <div
      className={`easy-choices${optionMedia ? ' with-pics' : ''}`}
      role="group"
      aria-label={spec.question || 'Choices'}
      data-agent-off=""
      data-agent-pending=""
    >
      {media}
      {head ??
        (spec.question && (
          <div className="easy-choices-q">
            <LinkText text={spec.question} />
          </div>
        ))}
      {spec.scope && <div className="easy-choices-scope">For: {spec.scope}</div>}
      <div className={optsClass(spec, optionMedia)}>
        {spec.options.map((o, i) => {
          const button = (
            <button
              key={o.label}
              className={`easy-choice ${multiple && picked.has(o.label) ? 'on' : ''}`}
              onClick={() => {
                if (multiple) toggle(o.label)
                else {
                  setAnswered(o.label)
                  onAnswer(o.label, spec.question)
                }
              }}
            >
              {multiple && <span className="easy-choice-box">{picked.has(o.label) ? '☑' : '☐'}</span>}
              <span className="easy-choice-label">{o.label}</span>
              {o.hint && <span className="easy-choice-hint">{shownHint(o)}</span>}
            </button>
          )
          return optionMedia ? (
            <div key={o.label} className="easy-choice-cell">
              {optionMedia.of(i)}
              {button}
            </div>
          ) : (
            button
          )
        })}
        {other && !otherOpen && (
          <button
            className="easy-choice easy-choice-other"
            data-testid="choices-other"
            onClick={() => setOtherOpen(true)}
          >
            <span className="easy-choice-label">Other…</span>
          </button>
        )}
      </div>
      {other && otherOpen && (
        <form
          className="easy-choices-other"
          onSubmit={(e) => {
            e.preventDefault()
            const t = otherText.trim()
            if (!t) return
            if (multiple) sendMulti()
            else {
              setAnswered(t)
              onAnswer(t, spec.question)
            }
          }}
        >
          <input
            autoFocus
            value={otherText}
            onChange={(e) => setOtherText(e.target.value)}
            placeholder="Your own answer…"
            aria-label="Your own answer"
            data-testid="choices-other-input"
          />
          {!multiple && (
            <button type="submit" className="easy-choices-send" disabled={!otherText.trim()}>
              Send
            </button>
          )}
        </form>
      )}
      {multiple && (
        <button
          className="easy-choices-send"
          disabled={picked.size === 0 && !(otherOpen && otherText.trim())}
          onClick={sendMulti}
        >
          Send{picked.size ? ` ${picked.size}` : ''}
        </button>
      )}
    </div>
  )
}

const optsClass = (spec: ChoiceSpec, pics?: OptionMedia): string =>
  `easy-choices-opts${pics ? ` pics n${spec.options.length}${pics.tall ? ' tall' : ''}` : ''}`

/**
 * A question that is no longer open, wherever it was settled (shared/ask-link.ts): the options
 * stay, the chosen one marked and the rest dimmed, nothing clickable, and one line saying what
 * happened ("You chose: Yes, merge and deploy on its card"). Set aside with Not now: the options
 * dimmed and a Show that brings the question back.
 */
export function ChoicesSettled({
  spec,
  view,
  onShow,
  media
}: {
  spec: ChoiceSpec
  media?: React.ReactNode
  view: Exclude<AskView, { state: 'open' }>
  onShow?: () => void
}): React.JSX.Element {
  const chosen = new Set(view.state === 'answered' ? view.choice.map(norm) : [])
  return (
    <div
      className={`easy-choices settled ${view.state === 'answered' ? 'answered' : 'stale'} ${view.state}`}
      data-testid={view.state === 'answered' ? 'choices-answered' : `choices-${view.state}`}
      aria-label={spec.question || 'Choices'}
      role="group"
    >
      {media}
      {spec.question && (
        <div className="easy-choices-q">
          <LinkText text={spec.question} />
        </div>
      )}
      {spec.scope && <div className="easy-choices-scope">For: {spec.scope}</div>}
      <div className="easy-choices-opts">
        {spec.options.map((o) => {
          const on = chosen.has(norm(o.label))
          return (
            <span
              key={o.label}
              className={`easy-choice ${on ? 'chosen' : 'dim'}`}
              aria-disabled="true"
              aria-current={on ? 'true' : undefined}
              data-testid={on ? 'choice-chosen' : undefined}
            >
              {spec.multiple ? (
                <span className="easy-choice-box">{on ? '☑' : '☐'}</span>
              ) : (
                <span className="easy-choice-mark" aria-hidden="true">
                  {on ? '✓' : ''}
                </span>
              )}
              <span className="easy-choice-label">{o.label}</span>
              {o.hint && <span className="easy-choice-hint">{shownHint(o)}</span>}
            </span>
          )
        })}
      </div>
      <div className="easy-choices-done" data-testid="choices-settled-line">
        {view.state === 'answered' && <span className="easy-choices-check">✓</span>}
        <span>{settledLine(view)}</span>
        {onShow && (
          <button className="easy-choices-show" data-testid="choices-show" onClick={onShow}>
            Show
          </button>
        )}
      </div>
    </div>
  )
}

/**
 * An ask block that knows it is one question wherever it shows: its own chat, an agent's card, the
 * Conductor's relayed copy. It draws as settled once ANY copy was answered (or set aside), and a
 * click is claimed in main before anything is sent (`asksAnswer`), so a stale copy can never send a
 * second answer. `route: 'agent'` = main already sent it to the agent (a relayed copy, or a card
 * with `deliver`); 'self' = `onAnswer` sends it the way it always did.
 */
export function LinkedChoices({
  req,
  via,
  other,
  deliver,
  aside,
  onAnswer,
  onSent,
  onFailed,
  media,
  head,
  optionMedia
}: {
  req: AskReq
  /** In the question's place while it is open. */
  head?: React.ReactNode
  optionMedia?: OptionMedia
  /** The pictures the agent showed with the question, drawn above it in every state. */
  media?: React.ReactNode
  via: AskVia
  other?: boolean
  /** Main sends the answer to the agent itself (an agent's card). */
  deliver?: boolean
  /** Show the settled look for a question set aside (with Show); off where Not now lives elsewhere. */
  aside?: boolean
  onAnswer?: (text: string, question?: string) => void
  /** Main delivered it (or the caller did): the card's "Sent: …". */
  onSent?: (text: string) => void
  onFailed?: (why: string) => void
}): React.JSX.Element {
  const view = useAskView(req)
  const [round, setRound] = useState(0)
  const [error, setError] = useState<string | null>(null)
  if (view && view.state !== 'open' && (view.state !== 'aside' || aside))
    return (
      <ChoicesSettled
        spec={req.spec}
        view={view}
        media={media}
        onShow={
          view.state === 'aside'
            ? () =>
                void window.cove
                  .asksAnswer(req, { aside: false }, { via })
                  .then((r) => putAskView(req, r.view))
            : undefined
        }
      />
    )
  return (
    <>
      <Choices
        key={round}
        spec={req.spec}
        other={other}
        media={media}
        head={head}
        optionMedia={optionMedia}
        onAnswer={(text, question) => {
          setError(null)
          void window.cove
            .asksAnswer(req, text, { via, deliver })
            .catch(() => ({
              ok: false as const,
              view: { state: 'open' as const },
              error: 'try again'
            }))
            .then((r) => {
              putAskView(req, r.view)
              if (r.ok) {
                if (r.route === 'self') onAnswer?.(text, question)
                onSent?.(text)
                return
              }
              // Answered somewhere else first (the view now says where), or the send failed.
              if (r.error) {
                setError(r.error)
                onFailed?.(r.error)
                setRound((n) => n + 1)
              }
            })
        }}
      />
      {error && !onFailed && (
        <span className="cr-failed" role="alert" data-testid="choices-send-failed">
          Not sent: {error}
        </span>
      )}
    </>
  )
}
