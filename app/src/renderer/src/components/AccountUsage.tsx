import { useState } from 'react'
import type { Account } from '../../../preload'
import { resetLabel } from '../../../shared/usage-reset'
import { money, tokenCount } from '../../../shared/key-spend'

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

/**
 * An API key's spend (2026-12-18, "Can we show the usage of the api key as well?"): today and
 * this month, counted from Superagent's own turns on it (main/key-spend.ts). Anthropic's own usage
 * API needs an Admin key, so the Console stays the place for everything else run on the key.
 */
export function KeySpend({ spend }: { spend: NonNullable<Account['spend']> }): React.JSX.Element {
  const col = (label: string, d: { tokens: number; costUsd: number; turns: number }) => (
    <span className="settings-usage-window settings-key-spend" key={label}>
      <span className="settings-usage-head">
        <span className="settings-usage-label">{label}</span>
        <span className="settings-usage-pct settings-key-cost">{money(d.costUsd)}</span>
      </span>
      <span className="settings-usage-reset">
        {d.turns
          ? `${tokenCount(d.tokens)} · ${d.turns} ${d.turns === 1 ? 'turn' : 'turns'}`
          : 'Not used yet'}
      </span>
    </span>
  )
  return (
    <div className="settings-account-usage" data-count={2} data-testid="key-spend">
      {col('Today', spend.today)}
      {col('This month', spend.month)}
      <span className="settings-usage-credits">
        Counted from Superagent’s runs on this key
        {spend.since ? ` since ${new Date(spend.since + 'T12:00').toLocaleDateString()}` : ''}.
        console.anthropic.com shows all use of it.
      </span>
    </div>
  )
}
