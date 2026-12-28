import './review-chip.css'
import { reviewChip, type ReviewInfo } from '../../../shared/conductor-review'

const PHASE_TIP = {
  fixing: 'Its review found problems. The agent has them and is working on them.',
  checking: 'Its review found problems and the agent has answered. Nobody has confirmed the fixes yet; the Conductor was asked to check them.'
}

/** The small chip on an agent's row and in its receipt: reviewing / verified / needs fixes / being fixed / checking fixes. */
export function ReviewChip({ review }: { review?: ReviewInfo | null }): React.JSX.Element | null {
  const label = reviewChip(review)
  if (!review || !label) return null
  return (
    <span
      className={`rv-chip ${review.resolved ? (review.minorOpen ? 'minor-open' : 'verified') : (review.phase ?? review.state)}`}
      data-testid="review-chip"
      data-state={review.state}
      title={(review.phase ? `${PHASE_TIP[review.phase]}\n\n` : '') + (review.summary ? review.summary.slice(0, 300) : label)}
    >
      {label}
    </span>
  )
}
