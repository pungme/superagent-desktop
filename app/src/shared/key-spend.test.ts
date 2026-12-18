import { describe, it, expect } from 'vitest'
import {
  addSpend,
  dayKey,
  money,
  spendLine,
  summarize,
  tokenCount,
  turnSpend,
  type SpendStore
} from './key-spend'

// The real CLI's two results of one process (2.1.352, haiku, 2026-12-18).
const R1 = {
  type: 'result',
  total_cost_usd: 0.00342395,
  usage: { input_tokens: 2, cache_creation_input_tokens: 16505, cache_read_input_tokens: 12025, output_tokens: 5 },
  modelUsage: {
    'claude-haiku-5-5': { inputTokens: 2, outputTokens: 5, cacheReadInputTokens: 12025, cacheCreationInputTokens: 16505, costUSD: 0.00342395 }
  }
}
const R2 = {
  type: 'result',
  total_cost_usd: 0.005092815,
  usage: { input_tokens: 2, cache_creation_input_tokens: 11047, cache_read_input_tokens: 28529, output_tokens: 5 },
  modelUsage: {
    'claude-haiku-5-5': { inputTokens: 4, outputTokens: 10, cacheReadInputTokens: 40554, cacheCreationInputTokens: 27552, costUSD: 0.005092815 }
  }
}

describe('turnSpend', () => {
  it('counts each turn once: the cost grows over the process, the tokens are the turn’s', () => {
    const a = turnSpend(R1, null)!
    expect(a.tokens).toBe(28537)
    expect(a.costUsd).toBeCloseTo(0.00342395, 8)
    const b = turnSpend(R2, a.totals)!
    expect(b.tokens).toBe(39583)
    expect(b.costUsd).toBeCloseTo(0.005092815 - 0.00342395, 8)
  })

  it('a resumed process with restored totals counts only this turn’s share', () => {
    const b = turnSpend(R2, null)!
    expect(b.costUsd).toBeCloseTo(0.005092815 * (39583 / 68120), 8)
    expect(b.costUsd).toBeLessThan(0.005092815)
  })

  it('ignores anything but a result', () => {
    expect(turnSpend({ type: 'assistant' }, null)).toBeNull()
  })
})

describe('summary', () => {
  it('adds up today and this month, keeps about a year', () => {
    const now = new Date(2026, 11, 18, 14).getTime()
    let s: SpendStore = {}
    s = addSpend(s, 'k', now, 1000, 0.5)
    s = addSpend(s, 'k', now - 3_600_000, 500, 0.25)
    s = addSpend(s, 'k', new Date(2026, 11, 2).getTime(), 2000, 1)
    s = addSpend(s, 'k', new Date(2026, 10, 30).getTime(), 9000, 9)
    s = addSpend(s, 'other', now, 1, 1)
    const sum = summarize(s, 'k', now)
    expect(sum.today).toEqual({ tokens: 1500, costUsd: 0.75, turns: 2 })
    expect(sum.month).toEqual({ tokens: 3500, costUsd: 1.75, turns: 3 })
    expect(sum.since).toBe('2026-11-30')
    s = addSpend(s, 'k', now + 400 * 86_400_000, 1, 0)
    expect(Object.keys(s.k)).not.toContain(dayKey(new Date(2026, 10, 30).getTime()))
  })

  it('says it plainly', () => {
    expect(money(0)).toBe('$0.00')
    expect(money(0.004)).toBe('<$0.01')
    expect(money(8.1)).toBe('$8.10')
    expect(tokenCount(820)).toBe('820 tokens')
    expect(tokenCount(12_400)).toBe('12k tokens')
    expect(tokenCount(3_100_000)).toBe('3.1M tokens')
    expect(
      spendLine({
        today: { tokens: 1, costUsd: 0.42, turns: 1 },
        month: { tokens: 1, costUsd: 8.1, turns: 1 },
        since: null
      })
    ).toBe('Today $0.42 · This month $8.10')
  })
})
