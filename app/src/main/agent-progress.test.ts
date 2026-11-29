import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createProgress, type ProgressKeeper } from './agent-progress'
import type { ProgressEvent } from '../shared/agent-progress'

const T0 = 1_700_000_000_000

function setup(saved: Record<string, { ts: number; data: string }[]> = {}): {
  p: ProgressKeeper
  kv: Map<string, string>
  changed: ReturnType<typeof vi.fn>
  tail: ReturnType<typeof vi.fn>
  tick: (ms: number) => number
} {
  const kv = new Map<string, string>()
  const changed = vi.fn()
  let clock = T0
  const tail = vi.fn((chatId: string) => saved[chatId] ?? [])
  const p = createProgress({
    tail,
    kvGet: (k) => kv.get(k),
    kvSet: (k, v) => void kv.set(k, v),
    changed,
    now: () => clock,
    throttleMs: 1000
  })
  return { p, kv, changed, tail, tick: (ms: number) => (clock += ms) }
}
const todos = (...statuses: string[]): ProgressEvent => ({
  kind: 'tool',
  name: 'TodoWrite',
  task: { todos: statuses.map((status, i) => ({ text: `s${i}`, status })) }
})

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('createProgress', () => {
  it('rebuilds an agent’s progress from its saved events, once', () => {
    const { p, tail } = setup({
      a: [
        { ts: T0, data: JSON.stringify({ kind: 'user', text: 'go' }) },
        {
          ts: T0 + 1,
          data: JSON.stringify(todos('completed', 'in_progress', 'pending', 'pending'))
        },
        { ts: T0 + 2, data: 'not json' }
      ]
    })
    expect(p.progressOf('w', 'a', 'working')).toMatchObject({ pct: 38, source: 'tasks' })
    p.progressOf('w', 'a', 'working')
    expect(tail).toHaveBeenCalledTimes(1)
    expect(p.progressOf('w', 'b', 'working')).toBeUndefined()
  })

  it('tells the windows when the number moves, throttled, and not for events that change nothing', () => {
    const { p, changed, tick } = setup()
    p.onEvent('w', 'a', { kind: 'tool', name: 'Read', detail: 'x' })
    p.onEvent('w', 'a', { kind: 'tool', name: 'Grep', detail: 'y' }) // same phase: nothing new
    p.onEvent('w', 'a', { kind: 'assistant', text: 'hello' })
    vi.runAllTimers()
    expect(changed).toHaveBeenCalledTimes(1)
    tick(100)
    p.onEvent('w', 'a', todos('completed', 'pending'))
    p.onEvent('w', 'a', todos('completed', 'completed', 'pending'))
    vi.advanceTimersByTime(500)
    expect(changed).toHaveBeenCalledTimes(1) // within the throttle: held back, then once
    tick(1000)
    vi.runAllTimers()
    expect(changed).toHaveBeenCalledTimes(2)
  })

  it('keeps finished runs’ lengths per project for the time guess', () => {
    const { p, kv, tick } = setup()
    for (const chat of ['a', 'b', 'c']) {
      p.onEvent('w', chat, { kind: 'user', text: 'go' })
      tick(10 * 60_000)
      p.onEvent('w', chat, { kind: 'tool', name: 'Read', detail: 'x' })
      p.onEvent('w', chat, { kind: 'turn_end' })
    }
    const runs = JSON.parse(kv.get('conductor.runMs:w') ?? '[]')
    expect(runs).toHaveLength(3)
    expect(runs.every((r: { ms: number }) => r.ms === 10 * 60_000)).toBe(true)
    // A fourth agent that has only read for a long while: lifted by time, still a guess.
    p.onEvent('w', 'd', { kind: 'user', text: 'go' })
    p.onEvent('w', 'd', { kind: 'tool', name: 'Read', detail: 'x' })
    const early = p.progressOf('w', 'd', 'working')!.pct
    tick(9 * 60_000)
    const later = p.progressOf('w', 'd', 'working')!
    expect(later.pct).toBeGreaterThan(early)
    expect(later.approx).toBe(true)
  })

  it('knows when an agent gives nothing to read progress from', () => {
    const { p } = setup()
    p.onEvent('w', 'a', { kind: 'tool', name: 'Read', detail: 'x' })
    expect(p.unreadable('a')).toBe(true)
    p.onEvent('w', 'a', { kind: 'assistant', text: 'Progress: 1/3 steps' })
    expect(p.unreadable('a')).toBe(false)
  })
})
