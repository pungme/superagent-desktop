import { describe, expect, it } from 'vitest'
import {
  memoryTight,
  AGENT_LIMITS,
  LOAD_POLICY,
  agentRoom,
  parseCeiling,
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
  it('busy at 1.5 × cores, calm below 1 ×, overloaded at 3 ×', () => {
    expect(LOAD_POLICY.busyRatio).toBe(1.5)
    expect(LOAD_POLICY.calmRatio).toBe(1)
    expect(overBusyLine({ load1: 26.9, cores: 18 })).toBe(false)
    expect(overBusyLine({ load1: 27, cores: 18 })).toBe(true)
    expect(isCalm({ load1: 17.9, cores: 18 })).toBe(true)
    expect(isCalm({ load1: 18, cores: 18 })).toBe(false)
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
    expect(capKey({ kind: 'e2e' })).toBe('e2e')
    expect(capKey({ kind: 'build' })).toBeNull()
    expect(kindCap('e2e-window')).toBe(1)
    expect(kindCap('e2e')).toBe(2)
    expect(kindCap('xcode')).toBe(1)
    expect(kindCap('test')).toBe(Infinity)
    expect(kindCap('build')).toBe(Infinity)
    expect(isUngated('typecheck')).toBe(true)
    expect(isUngated('test')).toBe(false)
  })

  it('says its lines in words', () => {
    expect(thresholdsText(18)).toBe('busy at load 27 (1.5 × 18 cores), calm again below 18')
  })
})

describe('load policy: the busy latch', () => {
  it('turns on at the busy line, stays on until calm, does not flap in between', () => {
    const busy = createBusyLatch()
    const at = (l: number): boolean => busy({ load1: l, cores: 18 })
    expect(at(20)).toBe(false) // rising, under 1.5 ×
    expect(at(26)).toBe(false)
    expect(at(28)).toBe(true)
    expect(at(22)).toBe(true) // falling, still over 1 ×
    expect(at(19)).toBe(true)
    expect(at(17)).toBe(false) // calm
    expect(at(22)).toBe(false) // rising again: not busy until 27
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

describe('agent room: the gate that replaced the cap of 4', () => {
  const calm = { load1: 4, cores: 18 }
  const busy = { load1: 23 * 2.5, cores: 18, busy: true }
  const base = { active: 4, ceiling: 12, sample: calm, holdBack: true, memory: { availableMb: 8000, pressure: 'normal' as const } }

  it('a calm Mac with memory starts agents freely, far past the old 4', () => {
    expect(agentRoom({ ...base, active: 4 })).toEqual({ ok: true })
    expect(agentRoom({ ...base, active: 11 })).toEqual({ ok: true })
  })

  it('a busy Mac holds them, and says so with the numbers', () => {
    const r = agentRoom({ ...base, sample: { load1: 23, cores: 18, busy: true } })
    expect(r).toMatchObject({ ok: false, kind: 'busy', why: 'Mac busy: load 23 on 18 cores', short: 'Mac busy' })
    // not busy until the latch says so, even at a high-ish load
    expect(agentRoom({ ...base, sample: { load1: 30, cores: 18, busy: false } }).ok).toBe(true)
    expect(busy.busy).toBe(true)
  })

  it('hold-back off: the load and memory never hold an agent, the ceiling still does', () => {
    expect(agentRoom({ ...base, holdBack: false, sample: busy, memory: { availableMb: 100 } }).ok).toBe(true)
    expect(agentRoom({ ...base, holdBack: false, active: 12 })).toMatchObject({ ok: false, kind: 'ceiling' })
  })

  it('the ceiling holds at exactly that many, "No limit" never', () => {
    expect(agentRoom({ ...base, active: 12 })).toMatchObject({
      ok: false,
      kind: 'ceiling',
      why: '12 agents are working, the most at once is 12 (Settings → Advanced)'
    })
    expect(agentRoom({ ...base, ceiling: 2, active: 2 }).ok).toBe(false)
    expect(agentRoom({ ...base, ceiling: null, active: 99 }).ok).toBe(true)
  })

  it('little AVAILABLE memory holds one more agent (≈250 MB each, 1 GB kept)', () => {
    const need = AGENT_LIMITS.agentRamMb + AGENT_LIMITS.ramHeadroomMb
    expect(agentRoom({ ...base, memory: { availableMb: need } }).ok).toBe(true)
    const r = agentRoom({ ...base, memory: { availableMb: need - 1, pressure: 'normal' } })
    expect(r).toMatchObject({ ok: false, kind: 'memory', short: 'low memory' })
    expect(!r.ok && r.why).toBe('Mac low on memory: 1.2 GB available, an agent needs about 250 MB')
    expect(agentRoom({ ...base, memory: null }).ok).toBe(true) // unknown: no memory gate
  })

  it('the kernel saying warn or critical holds, whatever is available', () => {
    const warn = agentRoom({ ...base, memory: { availableMb: 9000, pressure: 'warn' } })
    expect(warn).toMatchObject({ ok: false, kind: 'memory', short: 'memory pressure' })
    expect(!warn.ok && warn.why).toBe('Mac under memory pressure (warn): 8.8 GB available')
    expect(agentRoom({ ...base, memory: { availableMb: 9000, pressure: 'critical' } }).ok).toBe(false)
  })

  it('"start it anyway" skips every check', () => {
    expect(agentRoom({ ...base, sample: busy, active: 30, memory: { availableMb: 0, pressure: 'critical' as const }, now: true }).ok).toBe(true)
  })

  it('the stored ceiling is a whole number from 2 to 30, "none", or the default', () => {
    expect(parseCeiling(undefined)).toBe(12)
    expect(parseCeiling('none')).toBe('none')
    expect(parseCeiling(1)).toBe(2)
    expect(parseCeiling(99)).toBe(30)
    expect(parseCeiling('8')).toBe(8)
    expect(parseCeiling(7.6)).toBe(8)
    expect(parseCeiling('junk')).toBe(12)
  })
})

describe('crash storm', () => {
  it('counts as busy once the crash reporter eats CPU, and not before', async () => {
    const { crashStorm, loadDuringCrashStorm, overBusyLine } = await import('./load-policy')
    expect(crashStorm(20)).toBe(false)
    expect(crashStorm(95)).toBe(true)
    const calm = { load1: 3, cores: 18 }
    expect(loadDuringCrashStorm(calm, 20)).toEqual(calm)
    expect(overBusyLine(loadDuringCrashStorm(calm, 95))).toBe(true)
    expect(loadDuringCrashStorm({ load1: 60, cores: 18 }, 95).load1).toBe(60)
  })
})

describe('load policy: memory counts', () => {
  it('tight memory is busy on its own', () => {
    expect(memoryTight({ availableMb: 1500, pressure: 'normal' })).toBe(true)
    expect(memoryTight({ availableMb: 9000, pressure: 'warn' })).toBe(true)
    expect(memoryTight({ availableMb: 9000, pressure: 'normal' })).toBe(false)
    expect(memoryTight(null)).toBe(false)
  })
})
