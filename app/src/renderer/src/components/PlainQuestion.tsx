import { LinkText } from './Choices'

/**
 * A technical question: first what it means, in the asking agent's plain words (shared/ask-plain.ts `plainOf`), then the
 * question as it was written, one press away. The summary is the agent's text and says so; it is drawn as bare text, so
 * nothing in it is a link or a button. Opening and closing answers nothing.
 */
export function PlainQuestion({
  plain,
  question,
  by,
  open,
  onOpen
}: {
  plain: string
  question: string
  by: string
  open: boolean
  onOpen: (v: boolean) => void
}): React.JSX.Element {
  return (
    <div className="dec-plain" data-testid="decision-plain">
      <p className="dec-plain-by">In plain words, by {by}</p>
      <p className="dec-plain-t" data-testid="decision-plain-text">
        {plain}
      </p>
      <button
        className="dec-q dec-plain-more"
        aria-expanded={open}
        onClick={() => onOpen(!open)}
        data-testid="decision-plain-details"
      >
        {open ? 'Hide the original question' : 'Show the original question'}
      </button>
      {open && (
        <p className="dec-plain-o" data-testid="decision-original">
          <LinkText text={question} />
        </p>
      )}
    </div>
  )
}
