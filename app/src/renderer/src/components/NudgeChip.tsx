/**
 * "↻ nudged 2×": the Conductor sent this agent on after it stopped early (`nudgeChip` in
 * shared/conductor.ts). Quiet on purpose; the sentence is in the tooltip and for screen readers.
 */
export function NudgeChip({
  chip,
  compact = false
}: {
  chip: { label: string; title: string }
  compact?: boolean
}): React.JSX.Element {
  return (
    <span
      className={`cr-chip cr-nudge${compact ? ' compact' : ''}`}
      data-testid="conductor-nudged"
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
        <path d="M13 8a5 5 0 1 1-1.6-3.7" />
        <path d="M13 2.6v2.6h-2.6" />
      </svg>
      {compact ? chip.label.replace('nudged ', '') : chip.label}
    </span>
  )
}
