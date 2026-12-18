import { describe, it, expect, vi } from 'vitest'
import { mkdtempSync, readFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { dropKeySpend, forgetKeyProcess, keySpendOf, recordKeyTurn, setupKeySpend } from './key-spend'

const result = (total: number, turnTokens: number, running: number): Record<string, unknown> => ({
  type: 'result',
  total_cost_usd: total,
  usage: { input_tokens: turnTokens },
  modelUsage: { m: { inputTokens: running } }
})

describe('key spend', () => {
  it('records each turn of each process once, kept on disk without any key', async () => {
    vi.useFakeTimers()
    const dir = mkdtempSync(join(tmpdir(), 'key-spend-'))
    const onChange = vi.fn()
    setupKeySpend(dir, onChange)
    const now = new Date(2026, 11, 18, 12).getTime()
    recordKeyTurn('claude:k', 'p1', result(0.1, 100, 100), now)
    recordKeyTurn('claude:k', 'p1', result(0.25, 50, 150), now)
    recordKeyTurn('claude:k', 'p2', result(0.05, 10, 10), now)
    recordKeyTurn('claude:k', 'p2', { type: 'assistant' }, now)
    const s = keySpendOf('claude:k', now)
    expect(s.today.turns).toBe(3)
    expect(s.today.tokens).toBe(160)
    expect(s.today.costUsd).toBeCloseTo(0.3, 10)
    expect(onChange).not.toHaveBeenCalled()
    vi.advanceTimersByTime(2100)
    expect(onChange).toHaveBeenCalledTimes(1)
    // A new process of the same id counts from nothing.
    forgetKeyProcess('p1')
    recordKeyTurn('claude:k', 'p1', result(0.02, 5, 5), now)
    expect(keySpendOf('claude:k', now).today.costUsd).toBeCloseTo(0.32, 10)
    // Read back from disk.
    setupKeySpend(dir, onChange)
    expect(keySpendOf('claude:k', now).month.turns).toBe(4)
    expect(readFileSync(join(dir, 'key-spend.json'), 'utf8')).not.toMatch(/sk-ant/)
    dropKeySpend('claude:k')
    expect(keySpendOf('claude:k', now).month.turns).toBe(0)
    vi.useRealTimers()
  })
})
