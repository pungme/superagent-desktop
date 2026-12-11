import { keepChip } from '../../../shared/keep-until-done'
import type { ConductorSession } from '../../../shared/conductor'

/**
 * "keeps going · 3": the agent has "Keep going until done" on and was sent on 3 times in this run
 * (`keepChip` in shared/keep-until-done.ts). A run that hit its ceiling says so in the tooltip and
 * the chip turns amber.
 */
export function KeepChip({
  s,
  compact = false
}: {
  s: Pick<ConductorSession, 'keepUntilDone' | 'keepRunCount' | 'keepRunNote'>
  compact?: boolean
}): React.JSX.Element | null {
  const chip = keepChip(s)
  if (!chip) return null
  return (
    <span
      className={`cr-chip cr-keep${compact ? ' compact' : ''}${chip.stopped ? ' stopped' : ''}`}
      data-testid="conductor-keeps-going"
      title={chip.title}
      aria-label={chip.title}
      role="img"
    >
      <svg
        viewBox="0 0 16 16"
        width="10"
        height="10"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M2.5 8h9M8.5 4l4 4-4 4" />
        <path d="M13.5 3v10" />
      </svg>
      {compact ? chip.label.replace('keeps going', '').replace(' · ', '') || 'on' : chip.label}
    </span>
  )
}
