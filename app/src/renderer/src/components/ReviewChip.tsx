import './review-chip.css'
import { reviewChip, type ReviewInfo } from '../../../shared/conductor-review'

/** The small chip on an agent's row and in its receipt: reviewing / verified / needs fixes. */
export function ReviewChip({ review }: { review?: ReviewInfo | null }): React.JSX.Element | null {
  const label = reviewChip(review)
  if (!review || !label) return null
  return (
    <span
      className={`rv-chip ${review.resolved ? (review.minorOpen ? 'minor-open' : 'verified') : review.state}`}
      data-testid="review-chip"
      data-state={review.state}
      title={review.summary ? review.summary.slice(0, 300) : label}
    >
      {label}
    </span>
  )
}
