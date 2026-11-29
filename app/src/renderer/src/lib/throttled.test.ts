import { describe, it, expect, vi, afterEach } from 'vitest'
import { throttled } from './throttled'

afterEach(() => vi.useRealTimers())

describe('a refresh asked for in bursts', () => {
  it('runs at once, then once at the end of the gap for a whole burst', () => {
    vi.useFakeTimers()
    let n = 0
    const r = throttled(() => n++, 1500)
    r.soon()
    expect(n).toBe(1)
    for (let i = 0; i < 10; i++) {
      vi.advanceTimersByTime(100)
      r.soon()
    }
    expect(n).toBe(1)
    vi.advanceTimersByTime(500)
    expect(n).toBe(2) // the burst's news is never left out
    vi.advanceTimersByTime(5000)
    expect(n).toBe(2)
    r.soon() // quiet for longer than the gap: at once again
    expect(n).toBe(3)
  })

  it('a change the person made runs now and takes the waiting one with it', () => {
    vi.useFakeTimers()
    let n = 0
    const r = throttled(() => n++, 1500)
    r.soon()
    r.soon()
    expect(n).toBe(1)
    r.now()
    expect(n).toBe(2)
    vi.advanceTimersByTime(2000)
    expect(n).toBe(2)
  })

  it('cancel drops a waiting run', () => {
    vi.useFakeTimers()
    let n = 0
    const r = throttled(() => n++, 1000)
    r.soon()
    r.soon()
    r.cancel()
    vi.advanceTimersByTime(2000)
    expect(n).toBe(1)
  })
})
