import { afterEach, describe, expect, it, vi } from 'vitest'
import { withDeadline } from './dictation-deadline'

afterEach(() => vi.useRealTimers())

describe('withDeadline', () => {
  it('gives the raw words when the cleanup never answers (the stuck shimmer)', async () => {
    vi.useFakeTimers()
    const never = new Promise<string>(() => {})
    const p = withDeadline(never, 10_000, 'raw')
    await vi.advanceTimersByTimeAsync(10_000)
    await expect(p).resolves.toBe('raw')
  })
  it('gives the answer when it comes in time', async () => {
    await expect(withDeadline(Promise.resolve('clean'), 10_000, 'raw')).resolves.toBe('clean')
  })
  it('falls back when the work throws', async () => {
    await expect(withDeadline(Promise.reject(new Error('x')), 10_000, 'raw')).resolves.toBe('raw')
  })
})
