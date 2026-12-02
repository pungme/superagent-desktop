import {
  bestAccount,
  earliestReset,
  formatReset,
  switchedText,
  LIMIT_CARRY_ON,
  type Pickable
} from '../shared/account-limits'
import type { Limit } from './accounts'
import type { RoutineOutcome, RoutineStep } from './agent-backend'

/**
 * Which account a routine run uses, and what happens when it runs out of allowance.
 * The same rules as the agents (`bestAccount`, the carry-on after a limit), without
 * Electron, so the scheduler's account handling is tested on its own.
 *
 * - Before each run: the best account (the default while it has room, else the
 *   roomiest); accounts known to be out are skipped.
 * - A limit mid-run: the account is marked, the run carries on with the best other
 *   account (resumed where it stopped when the agent gives a session to resume), one
 *   quiet line in the run log, nothing shown as failed.
 * - Every account out: the run is skipped, not failed, and the routine is due again
 *   right after the earliest reset.
 */

/** What one attempt reports: the outcome, the limit that cut it short, its session. */
export interface Attempt extends RoutineOutcome {
  /** The usage limit that ended the run, when one did. */
  limit?: Limit | null
  /** The agent's own conversation id, to resume on another account. */
  sessionId?: string | null
}

export interface RoutineAccount extends Pickable {
  name: string
}

export interface AccountRunDeps {
  accounts: () => RoutineAccount[]
  now: () => number
  /** One run on `account`; `resume` is set when it continues a run a limit cut off. */
  attempt: (
    account: RoutineAccount,
    resume: { sessionId: string | null; carryOn: string } | null,
    earlier: RoutineStep[]
  ) => Promise<Attempt>
  /** Remember the account is out; returns the time it is out until. */
  markLimited: (accountId: string, until: number | null) => number
  tz?: string
}

export interface AccountRunResult extends RoutineOutcome {
  /** Every account was out: nothing ran (or the rest could not carry on). */
  skipped?: { until: number | null }
}

/** The run log's one quiet line after a switch. */
export function switchStep(
  to: string,
  from: string,
  limit: Limit,
  now: number,
  tz?: string
): RoutineStep {
  return { kind: 'text', text: `↻ ${switchedText(to, from, limit.window, limit.until, now, tz)}` }
}

/** "All accounts out · next try after 12pm". */
export function skippedText(until: number | null, now: number, tz?: string): string {
  return until
    ? `All accounts out · next try after ${formatReset(until, now, tz)}`
    : 'All accounts out · next try on the next run'
}

/** A routine is due again this long after the reset it was waiting for. */
export const AFTER_RESET_MS = 60_000

export async function runOnBestAccount(deps: AccountRunDeps): Promise<AccountRunResult> {
  let steps: RoutineStep[] = []
  let tokens = 0
  let resume: { sessionId: string | null; carryOn: string } | null = null
  let from: RoutineAccount | null = null
  let lastLimit: Limit | null = null
  const tried = new Set<string>()

  for (;;) {
    const list = deps.accounts()
    const account = bestAccount(list.filter((a) => !tried.has(a.id)))
    if (!account) {
      const until = earliestReset(list)
      return {
        ok: false,
        summary: skippedText(until, deps.now(), deps.tz),
        steps,
        tokens,
        skipped: { until }
      }
    }
    if (from && lastLimit)
      steps = [...steps, switchStep(account.name, from.name, lastLimit, deps.now(), deps.tz)]
    tried.add(account.id)
    const out = await deps.attempt(account, resume, steps)
    steps = [...steps, ...out.steps]
    tokens += out.tokens
    // A model's limit (not the account's) is an ordinary failure for a routine.
    if (out.ok || !out.limit || out.limit.model) {
      return { ok: out.ok, summary: out.summary, steps, tokens }
    }
    deps.markLimited(account.id, out.limit.until)
    from = account
    lastLimit = out.limit
    resume = out.sessionId ? { sessionId: out.sessionId, carryOn: LIMIT_CARRY_ON } : null
  }
}

/** When a routine is due next: just after the reset when it was skipped, else one interval on. */
export function nextRunAt(
  result: { skipped?: { until: number | null } },
  now: number,
  intervalMs: number
): number {
  return result.skipped?.until
    ? Math.max(result.skipped.until, now) + AFTER_RESET_MS
    : now + intervalMs
}
