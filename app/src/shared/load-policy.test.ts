import { describe, expect, it } from 'vitest'
import {
  LOAD_POLICY,
  createBusyLatch,
  defaultSlots,
  isCalm,
  isUngated,
  kindCap,
  overBusyLine,
  slotsFor,
  slotsUnderLoad,
  capKey,
  thresholdsText
} from './load-policy'

describe('load policy: the numbers', () => {
  it('busy at 2.5 × cores, calm below 1.5 ×, overloaded at 4 ×', () => {
    expect(LOAD_POLICY.busyRatio).toBe(2.5)
    expect(LOAD_POLICY.calmRatio).toBe(1.5)
    expect(overBusyLine({ load1: 44.9, cores: 18 })).toBe(false)
    expect(overBusyLine({ load1: 45, cores: 18 })).toBe(true)
    expect(isCalm({ load1: 26.9, cores: 18 })).toBe(true)
    expect(isCalm({ load1: 27, cores: 18 })).toBe(false)
    expect(overBusyLine({ load1: 5, cores: 0 })).toBe(false) // unknown cores: never busy
  })

  it('18 cores: no limit unless busy, 2 while busy, 1 in a meltdown', () => {
    expect(defaultSlots(18)).toBe(2)
    expect(defaultSlots(4)).toBe(1)
    expect(defaultSlots(36)).toBe(4)
    expect(slotsFor(2, { load1: 4, cores: 18 }, false)).toBe(Infinity)
    expect(slotsFor(2, { load1: 40, cores: 18 }, false)).toBe(Infinity)
    expect(slotsFor(2, { load1: 50, cores: 18 }, true)).toBe(2)
    expect(slotsFor(2, { load1: 89, cores: 18 }, true)).toBe(1)
    expect(slotsUnderLoad(1, { load1: 50, cores: 18 }, true)).toBe(1)
  })

  it('one Xcode build and one windowed e2e at a time; a typecheck never waits', () => {
    expect(LOAD_POLICY.maxWaitMs).toBe(120_000)
    expect(LOAD_POLICY.showWaitMs).toBe(10_000)
    expect(capKey({ kind: 'xcode' })).toBe('xcode')
    expect(capKey({ kind: 'e2e', windowed: true })).toBe('e2e-window')
    expect(capKey({ kind: 'e2e' })).toBeNull()
    expect(capKey({ kind: 'build' })).toBeNull()
    expect(kindCap('e2e-window')).toBe(1)
    expect(kindCap('e2e')).toBe(Infinity)
    expect(kindCap('xcode')).toBe(1)
    expect(kindCap('test')).toBe(Infinity)
    expect(kindCap('build')).toBe(Infinity)
    expect(isUngated('typecheck')).toBe(true)
    expect(isUngated('test')).toBe(false)
  })

  it('says its lines in words', () => {
    expect(thresholdsText(18)).toBe('busy at load 45 (2.5 × 18 cores), calm again below 27')
  })
})

describe('load policy: the busy latch', () => {
  it('turns on at the busy line, stays on until calm, does not flap in between', () => {
    const busy = createBusyLatch()
    const at = (l: number): boolean => busy({ load1: l, cores: 18 })
    expect(at(30)).toBe(false) // rising, under 2.5 ×
    expect(at(44)).toBe(false)
    expect(at(46)).toBe(true)
    expect(at(40)).toBe(true) // falling, still over 1.5 ×
    expect(at(28)).toBe(true)
    expect(at(26)).toBe(false) // calm
    expect(at(40)).toBe(false) // rising again: not busy until 45
    expect(at(89)).toBe(true)
  })
})

describe('load policy: idle', () => {
  it('idle under 1 × cores and not latched busy', async () => {
    const { isIdle } = await import('./load-policy')
    expect(isIdle({ load1: 4, cores: 18 })).toBe(true)
    expect(isIdle({ load1: 17.9, cores: 18 })).toBe(true)
    expect(isIdle({ load1: 18, cores: 18 })).toBe(false)
    expect(isIdle({ load1: 4, cores: 18, busy: true })).toBe(false)
    expect(isIdle({ load1: 0, cores: 0 })).toBe(false)
  })
})
