import { useLayoutEffect, useRef, useState } from 'react'
import { LinkText } from './Choices'

/**
 * A technical question: first what it means, in the asking agent's plain words (shared/ask-plain.ts `plainOf`), then
 * ALWAYS the question as it was written: a yes never rests on the summary alone. Only one that is `harmless`
 * (shared/decisions.ts) is cut, after three lines, with "Show all". The summary is the agent's text and says so; it is
 * drawn as bare text, so nothing in it is a link or a button. Opening and closing answers nothing.
 */
export function PlainQuestion({
  plain,
  question,
  by,
  harmless
}: {
  plain: string
  question: string
  by: string
  harmless: boolean
}): React.JSX.Element {
  const text = useRef<HTMLParagraphElement>(null)
  const [all, setAll] = useState(false)
  /** It is longer than what shows: measured, the card may be any width. */
  const [long, setLong] = useState(false)
  const cut = harmless && !all
  useLayoutEffect(() => {
    const el = text.current
    if (!el || !cut) return
    const look = (): void => setLong(el.scrollHeight > el.clientHeight + 1)
    look()
    const o = new ResizeObserver(look)
    o.observe(el)
    return () => o.disconnect()
  }, [cut, question])
  return (
    <div className="dec-plain" data-testid="decision-plain">
      <p className="dec-plain-by">In plain words, by {by}</p>
      <p className="dec-plain-t" data-testid="decision-plain-text">
        {plain}
      </p>
      <div className={`dec-plain-o${harmless ? '' : ' whole'}`}>
        <p className="dec-plain-by">The question itself</p>
        <p ref={text} className={cut ? 'cut' : undefined} data-testid="decision-original">
          <LinkText text={question} />
        </p>
        {harmless && long && (
          <button
            className="dec-q dec-plain-more"
            aria-expanded={all}
            onClick={() => setAll(!all)}
            data-testid="decision-plain-details"
          >
            {all ? 'Show less' : 'Show all'}
          </button>
        )}
      </div>
    </div>
  )
}
