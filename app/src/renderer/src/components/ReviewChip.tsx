import './review-chip.css'
import { reviewChip, reviewNote, type ReviewInfo } from '../../../shared/conductor-review'

const PHASE_TIP = {
  fixing: 'Its review found problems. The agent has them and is working on them.',
  checking: 'Its review found problems and the agent has answered. Nobody has confirmed the fixes yet; the Conductor was asked to check them.'
}

/** The small chip on an agent's row and in its receipt: reviewing / verified / needs fixes / being fixed / checking fixes. */
export function ReviewChip({ review }: { review?: ReviewInfo | null }): React.JSX.Element | null {
  const label = reviewChip(review)
  if (!review || !label) return null
  // Nothing was found wrong, but not all of it was checked: the warning colour, with the reason in words.
  const unchecked = !review.phase && !review.untested && !!review.nothingListed && !!review.unverified
  const why = review.phase ? PHASE_TIP[review.phase] : reviewNote(review)
  return (
    <span
      className={`rv-chip ${review.resolved ? (review.minorOpen ? 'minor-open' : 'verified') : review.untested ? 'untested' : unchecked ? 'inconclusive' : (review.phase ?? review.state)}`}
      data-testid="review-chip"
      data-state={review.state}
      title={(why ? `${why}\n\n` : '') + (review.summary ? review.summary.slice(0, 300) : label)}
    >
      {label}
    </span>
  )
}

/** Under the chips: what a review that named no problem left open. Nothing when the chip says it all. */
export function ReviewNote({ review }: { review?: ReviewInfo | null }): React.JSX.Element | null {
  const note = reviewNote(review)
  return note ? (
    <span className="rv-note" data-testid="review-note" title={note}>
      {note}
    </span>
  ) : null
}
