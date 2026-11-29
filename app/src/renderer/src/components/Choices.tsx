import { useState } from 'react'
import type { ChoiceSpec } from './assistantSegments'

/** The line a settled question leaves behind: the choice that was made. */
export function ChoicesAnswered({ text }: { text: string }): React.JSX.Element {
  return (
    <div className="easy-choices answered" data-testid="choices-answered">
      <span className="easy-choices-check">✓</span>
      {text}
    </div>
  )
}

/** A question nobody answered before the conversation moved on: read-only, quiet. */
export function ChoicesStale({ spec }: { spec: ChoiceSpec }): React.JSX.Element {
  return (
    <div className="easy-choices stale" data-testid="choices-stale">
      {spec.question && <div className="easy-choices-q">{spec.question}</div>}
      <div className="easy-choices-opts">
        {spec.options.map((o) => (
          <span key={o.label} className="easy-choice" aria-disabled="true">
            <span className="easy-choice-label">{o.label}</span>
            {o.hint && <span className="easy-choice-hint">{o.hint}</span>}
          </span>
        ))}
      </div>
    </div>
  )
}

export function Choices({
  spec,
  onAnswer,
  other
}: {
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

  if (answered !== null) return <ChoicesAnswered text={answered} />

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
    <div className="easy-choices" role="group" aria-label={spec.question || 'Choices'}>
      {spec.question && <div className="easy-choices-q">{spec.question}</div>}
      <div className="easy-choices-opts">
        {spec.options.map((o) => (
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
            {o.hint && <span className="easy-choice-hint">{o.hint}</span>}
          </button>
        ))}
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
