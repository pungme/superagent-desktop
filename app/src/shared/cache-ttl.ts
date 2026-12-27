/**
 * The prompt cache's lifetime for an agent's Claude Code process: one hour, for the conversation and
 * for its sub-agents.
 *
 * Claude Code gives the main conversation the one-hour cache only on a subscription within its plan.
 * With an API key, or on usage credits past the plan, it drops to five minutes, and sub-agents always
 * get five minutes (code.claude.com/docs/en/prompt-caching, "Which TTL each request gets"). An agent
 * here pauses for longer than that all the time: a Main between wake-ups, a worker on a build or a
 * test, a sub-agent waiting on a long command. After five minutes the whole conversation (100–350k
 * tokens) is written to the cache again, at 1.25x the input price, where a warm cache reads it at 0.1x.
 *
 * Real data, 11–18 Dec 2026 (`.superagent/token-savings/round2/ttl2.py` on a data copy): on the
 * one-hour cache the Mains cost $340 a week less and the workers $387 less than on five minutes
 * (the higher write price included); sub-agents, on five minutes everywhere, $239 less (+$499 for
 * dearer writes, −$738 of re-writes gone). On 18 Dec, the first day mostly on an API key, 83% of
 * cache writes were five-minute ones. Same models, same prompts: nothing about the answers changes,
 * and a cache hit starts the reply sooner than a re-write.
 *
 * A value the person set themselves wins, and so does FORCE_PROMPT_CACHING_5M (Claude Code puts it
 * above everything). Only for an agent's long-lived process: a one-shot `claude -p` makes one request
 * and is cheaper on five minutes.
 */
export const CACHE_TTL_ENV: Readonly<Record<string, string>> = {
  CLAUDE_CODE_PROMPT_CACHE_TTL: '1h',
  CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL: '1h'
}

/** What to add to an agent's environment `base` for the one-hour cache; nothing the person already set. */
export function cacheTtlEnv(base: Record<string, string | undefined>): Record<string, string> {
  const forced = (base.FORCE_PROMPT_CACHING_5M ?? '').trim()
  if (forced && forced !== '0' && forced.toLowerCase() !== 'false') return {}
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(CACHE_TTL_ENV)) {
    if (!(base[k] ?? '').trim()) out[k] = v
  }
  return out
}
