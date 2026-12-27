/**
 * What an API-key account cost (2026-12-18, "Can we show the usage of the api key as well?").
 * An API key has no plan windows: it is billed per token. Anthropic's usage and cost API needs an
 * Admin key (sk-ant-admin…), which a normal key cannot call, so the numbers are Superagent's own:
 * every Claude turn run on the key, as the CLI reports it.
 *
 * The CLI's result event: `usage` is THIS turn's tokens; `total_cost_usd` (and `modelUsage`) add
 * up over the whole process, so a turn's cost is the growth since the process's last result.
 * Checked with the real CLI (2.1.352): two turns gave 0.00342 then 0.00509, `modelUsage`
 * inputTokens 2 then 4, `usage.input_tokens` 2 both times.
 */

export interface SpendDay {
  /** Tokens sent and received: input, cache reads and writes, output. */
  tokens: number
  costUsd: number
  turns: number
}

/** Per account, per local day ("2026-12-18"). */
export type SpendStore = Record<string, Record<string, SpendDay>>

export interface SpendSummary {
  today: SpendDay
  month: SpendDay
  /** The day of the oldest record kept for this key, so "since" can be said. */
  since: string | null
}

/** Where a process's running totals stood at its last result. */
export interface ProcessTotals {
  costUsd: number
  tokens: number
}

const EMPTY: SpendDay = { tokens: 0, costUsd: 0, turns: 0 }

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0
}

/** All tokens of a `usage` block (one turn, or a model's running totals in camelCase). */
export function tokensOf(u: Record<string, unknown> | undefined | null): number {
  if (!u) return 0
  return (
    num(u.input_tokens ?? u.inputTokens) +
    num(u.output_tokens ?? u.outputTokens) +
    num(u.cache_read_input_tokens ?? u.cacheReadInputTokens) +
    num(u.cache_creation_input_tokens ?? u.cacheCreationInputTokens)
  )
}

/**
 * One result event → what that turn used, and the process's totals to keep for the next one.
 * `prev` null = the first result this process gave. A resumed session may start with totals
 * restored from before (its running tokens are more than this turn's): then only this turn's
 * share of the total cost is counted, by tokens.
 */
export function turnSpend(
  event: Record<string, unknown>,
  prev: ProcessTotals | null
): { tokens: number; costUsd: number; totals: ProcessTotals } | null {
  if (event?.type !== 'result') return null
  const tokens = tokensOf(event.usage as Record<string, unknown> | undefined)
  const total = num(event.total_cost_usd)
  const models = (event.modelUsage ?? {}) as Record<string, Record<string, unknown>>
  const running = Object.values(models).reduce((s, m) => s + tokensOf(m), 0) || tokens
  const totals = { costUsd: total, tokens: running }
  let costUsd: number
  if (prev && total >= prev.costUsd) costUsd = total - prev.costUsd
  else if (running > tokens && running > 0) costUsd = total * (tokens / running)
  else costUsd = total
  if (!tokens && !costUsd) return { tokens: 0, costUsd: 0, totals }
  return { tokens, costUsd, totals }
}

/** "2026-12-18" in local time. */
export function dayKey(at: number): string {
  const d = new Date(at)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** Days kept: a little over a year, enough for this month and last year's same month. */
export const KEEP_DAYS = 400

export function addSpend(
  store: SpendStore,
  accountId: string,
  at: number,
  tokens: number,
  costUsd: number
): SpendStore {
  const days = { ...(store[accountId] ?? {}) }
  const key = dayKey(at)
  const d = days[key] ?? EMPTY
  days[key] = { tokens: d.tokens + tokens, costUsd: d.costUsd + costUsd, turns: d.turns + 1 }
  const oldest = dayKey(at - KEEP_DAYS * 86_400_000)
  for (const k of Object.keys(days)) if (k < oldest) delete days[k]
  return { ...store, [accountId]: days }
}

export function summarize(store: SpendStore, accountId: string, now: number): SpendSummary {
  const days = store[accountId] ?? {}
  const today = dayKey(now)
  const month = today.slice(0, 8)
  const sum = (keys: string[]): SpendDay =>
    keys.reduce(
      (s, k) => ({
        tokens: s.tokens + days[k].tokens,
        costUsd: s.costUsd + days[k].costUsd,
        turns: s.turns + days[k].turns
      }),
      { ...EMPTY }
    )
  const keys = Object.keys(days).sort()
  return {
    today: sum(keys.filter((k) => k === today)),
    month: sum(keys.filter((k) => k.startsWith(month))),
    since: keys[0] ?? null
  }
}

/** "$0.42", "$12.30", "<$0.01", "$0.00". */
export function money(usd: number): string {
  if (usd <= 0) return '$0.00'
  if (usd < 0.01) return '<$0.01'
  if (usd < 1000) return `$${usd.toFixed(2)}`
  return `$${Math.round(usd).toLocaleString('en-US')}`
}

/** "820 tokens", "12.4k tokens", "3.1M tokens". */
export function tokenCount(n: number): string {
  if (n < 1000) return `${n} tokens`
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k tokens`
  return `${(n / 1_000_000).toFixed(n < 10_000_000 ? 1 : 0)}M tokens`
}

/** The chat menu's one line: "Today $0.42 · This month $8.10". */
export function spendLine(s: SpendSummary): string {
  return `Today ${money(s.today.costUsd)} · This month ${money(s.month.costUsd)}`
}
