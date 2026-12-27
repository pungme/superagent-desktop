import { describe, expect, it } from 'vitest'
import { TRIM_AGAIN_MS, trimAsk, trimKeep, type TrimContext, type TrimDevice } from './sim-trim'

const NOW = 1_800_000_000_000
const ipad: TrimDevice = { udid: 'ABC', name: 'iPad Pro 11-inch (M5)', state: 'Shutdown', sizeBytes: 60e9 }
const ctx = (o: Partial<TrimContext> = {}): TrimContext => ({
  now: NOW,
  held: new Set(),
  inUse: new Set(),
  kept: new Set(),
  ours: () => true,
  trimmedAt: () => null,
  why: 'auto',
  ...o
})

describe('which simulator may be cleared inside', () => {
  it('a large, free, shut-down pool device, used minutes ago or not', () => {
    expect(trimKeep(ipad, ctx())).toBeNull()
  })
  it.each(['auto', 'low-disk', 'manual'] as const)('never one in use, whoever asks (%s)', (why) => {
    for (const state of ['Booted', 'Booting', 'Shutting Down', 'Creating'])
      expect(trimKeep({ ...ipad, state }, ctx({ why }))).toBe('running')
    expect(trimKeep(ipad, ctx({ why, held: new Set(['ABC']) }))).toBe('held')
    expect(trimKeep(ipad, ctx({ why, inUse: new Set(['ABC']) }))).toBe('in-use')
    expect(trimKeep(ipad, ctx({ why, kept: new Set(['ABC']) }))).toBe('kept')
    // simctl's case does not decide it
    expect(trimKeep({ ...ipad, udid: 'abc' }, ctx({ why, held: new Set(['ABC']) }))).toBe('held')
  })
  it("the person's own device only on their click", () => {
    expect(trimKeep(ipad, ctx({ ours: () => false }))).toBe('not-ours')
    expect(trimKeep(ipad, ctx({ ours: () => false, why: 'low-disk' }))).toBe('not-ours')
    expect(trimKeep(ipad, ctx({ ours: () => false, why: 'manual' }))).toBeNull()
  })
  it('not a small one, nor the same one again the same day', () => {
    expect(trimKeep({ ...ipad, sizeBytes: 5e9 }, ctx())).toBe('small')
    expect(trimKeep({ ...ipad, sizeBytes: 5e9 }, ctx({ why: 'low-disk' }))).toBeNull()
    expect(trimKeep(ipad, ctx({ trimmedAt: () => NOW - TRIM_AGAIN_MS + 1 }))).toBe('recent')
    expect(trimKeep(ipad, ctx({ trimmedAt: () => NOW - TRIM_AGAIN_MS }))).toBeNull()
  })
})

describe('which simulator the person is asked about', () => {
  const ask = (d: Partial<TrimDevice>, o: Partial<TrimContext> = {}): string | null => {
    const c = ctx({ why: 'manual', ...o })
    const device = { ...ipad, ...d }
    return trimAsk(device, trimKeep(device, c), c)
  }
  it('a large one that is on while nobody uses it, and a large one outside the pool', () => {
    expect(ask({ state: 'Booted' })).toBe('switch-off')
    expect(ask({ name: 'iPhone 17 Pro' }, { ours: () => false })).toBe('clear')
    expect(ask({ name: 'iPhone 17 Pro', state: 'Booted' }, { ours: () => false })).toBe('switch-off')
  })
  it('never one that is held, tested on or marked Keep, one just starting, a small one or one cleared today', () => {
    const u = new Set(['ABC'])
    for (const o of [{ held: u }, { inUse: u }, { kept: u }, { trimmedAt: () => NOW - 1000 }]) expect(ask({ state: 'Booted' }, o)).toBeNull()
    expect(ask({ state: 'Booting' })).toBeNull()
    expect(ask({ state: 'Booted', sizeBytes: 5e9 })).toBeNull()
  })
  it('not the shared ones that are off: those go by themselves', () => {
    expect(ask({})).toBeNull()
  })
})
