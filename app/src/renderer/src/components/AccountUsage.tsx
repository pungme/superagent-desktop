import { useState } from 'react'
import type { Account } from '../../../preload'
import { resetLabel } from '../../../shared/usage-reset'

/** "just now", "12 min ago", "3 h ago": how old the numbers are. */
function ago(at: number, now: number): string {
  const min = Math.round((now - at) / 60_000)
  if (min < 1) return 'just now'
  if (min < 60) return `${min} min ago`
  const h = Math.round(min / 60)
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`
}

/**
 * How much of an account's allowance is used, one meter per window — the same
 * numbers `/usage` shows, read from the CLI (main/usage.ts). A window that has
 * started over since it was read is shown empty rather than as it was.
 */
export function AccountUsage({
  usage
}: {
  usage: NonNullable<Account['usage']>
}): React.JSX.Element {
  // The moment the numbers were drawn: new numbers draw them again.
  const [now] = useState(() => Date.now())
  return (
    <div
      className="settings-account-usage"
      data-count={usage.windows.length}
      title={`Updated ${ago(usage.at, now)}`}
    >
      {usage.credits && (
        <span className="settings-usage-credits" data-testid="usage-credits">
          Extra usage on: past a limit, turns are paid from your credits
        </span>
      )}
      {usage.windows.map((w) => {
        const over = w.resetsAt !== null && w.resetsAt <= now
        const pct = over ? 0 : w.percent
        return (
          <span
            key={w.label}
            className={`settings-usage-window ${pct >= 90 ? 'high' : pct >= 75 ? 'warn' : ''}`}
          >
            <span className="settings-usage-head">
              <span className="settings-usage-label">{w.label}</span>
              <span className="settings-usage-pct">{pct}% used</span>
            </span>
            <span
              className="settings-usage-bar"
              role="progressbar"
              aria-label={`${w.label} used`}
              aria-valuenow={pct}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <i style={{ width: `${pct}%` }} />
            </span>
            <span className="settings-usage-reset">
              {w.resetsAt && !over ? `Resets ${resetLabel(w.resetsAt, now)}` : ' '}
            </span>
          </span>
        )
      })}
    </div>
  )
}
