import { LinkText } from './Choices'

/**
 * A technical question: first what it means, in the asking agent's plain words (shared/ask-plain.ts `plainOf`), then
 * ALWAYS the question as it was written, whole: a yes never rests on the summary alone, and a long question explains
 * first and asks last, so no part of it is ever cut or folded (the card scrolls). The summary is the agent's text and
 * says so; it is drawn as bare text, so nothing in it is a link or a button.
 */
export function PlainQuestion({ plain, question, by }: { plain: string; question: string; by: string }): React.JSX.Element {
  return (
    <div className="dec-plain" data-testid="decision-plain">
      <p className="dec-plain-by">In plain words, by {by}</p>
      <p className="dec-plain-t" data-testid="decision-plain-text">
        {plain}
      </p>
      <div className="dec-plain-o">
        <p className="dec-plain-by">The question itself</p>
        <p data-testid="decision-original">
          <LinkText text={question} />
        </p>
      </div>
    </div>
  )
}
