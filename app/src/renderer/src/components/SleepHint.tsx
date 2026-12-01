import './sleep-hint.css'

/**
 * The quiet "sleeping" hint on an agent's card: its process is stopped to free memory and the next
 * message resumes the same conversation (shared/agent-sleep.ts). Not a state: the pill keeps
 * saying Done, Waiting, Later… This is only a small moon beside it, the words in its tooltip.
 */
const SLEEP_HINT_TITLE =
  'Sleeping: its process is stopped to free memory. A message wakes it and it carries on where it left off.'

export function SleepHint(): React.JSX.Element {
  return (
    <span
      className="sleep-hint"
      data-testid="conductor-sleeping"
      title={SLEEP_HINT_TITLE}
      aria-label="Sleeping"
      role="img"
    >
      <svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true">
        <path
          d="M13.2 9.6A5.6 5.6 0 0 1 6.4 2.8a5.6 5.6 0 1 0 6.8 6.8Z"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  )
}
