import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WATCH_TICK_MS, watchForSuspend } from './suspend-watch'

describe('watchForSuspend', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('stays quiet while ticks arrive on time', () => {
    const cb = vi.fn()
    const stop = watchForSuspend(cb)
    vi.advanceTimersByTime(10 * 60_000)
    expect(cb).not.toHaveBeenCalled()
    stop()
  })

  it('fires once, with the gap, when the clock jumps past a tick (a dark wake)', () => {
    const cb = vi.fn()
    const stop = watchForSuspend(cb)
    vi.advanceTimersByTime(WATCH_TICK_MS * 3)
    // The Mac sleeps 15 minutes: wall time moves, timers were frozen.
    vi.setSystemTime(Date.now() + 15 * 60_000)
    vi.advanceTimersByTime(WATCH_TICK_MS)
    expect(cb).toHaveBeenCalledTimes(1)
    expect(cb.mock.calls[0][0]).toBeGreaterThan(14 * 60_000)
    vi.advanceTimersByTime(WATCH_TICK_MS * 5)
    expect(cb).toHaveBeenCalledTimes(1)
    stop()
  })

  it('stops when told to', () => {
    const cb = vi.fn()
    watchForSuspend(cb)()
    vi.setSystemTime(Date.now() + 60_000)
    vi.advanceTimersByTime(WATCH_TICK_MS * 2)
    expect(cb).not.toHaveBeenCalled()
  })
})
