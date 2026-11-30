import { describe, expect, it } from 'vitest'
import {
  POOL_NAMES,
  assignFromPool,
  choosePool,
  extrasToDelete,
  madeByAgents,
  prunePlan,
  slotOf,
  type PoolDevice
} from './sim-pool'
import { claimsToRelease } from './sim-claims'

const d = (udid: string, name: string, state = 'Shutdown'): PoolDevice => ({ udid, name, state })
const created = new Set(['A', 'B', 'C', 'X1', 'X2'])

describe('pool', () => {
  it('names the three kinds the way the person asked', () => {
    expect(Object.values(POOL_NAMES)).toEqual(['iPhone 17', 'iPad Pro 11-inch (M5)', 'iPhone Duo'])
  })
  it('classifies the three kinds', () => {
    expect(slotOf({ name: 'iPhone 17' })).toBe('iphone')
    expect(slotOf({ name: 'iPad Pro 13-inch' })).toBe('ipad')
    expect(slotOf({ name: 'iPhone Duo (11)' })).toBe('duo')
    expect(slotOf({ name: 'Apple Watch' })).toBeNull()
  })
  it('reuses a free pool device and does not create while one is free', () => {
    const devs = [d('A', POOL_NAMES.iphone), d('B', POOL_NAMES.ipad)]
    expect(assignFromPool(devs, created, new Set(), 'iphone')).toEqual({ use: devs[0] })
  })
  it('gives an agent its own back', () => {
    const devs = [d('A', POOL_NAMES.iphone), d('X1', 'iPhone 17 (2)')]
    expect(assignFromPool(devs, created, new Set(['A']), 'iphone', 'A')).toEqual({ use: devs[0] })
  })
  it('creates the pool’s one only when that kind is missing', () => {
    expect(assignFromPool([d('A', POOL_NAMES.iphone)], created, new Set(), 'duo')).toEqual({
      create: { name: POOL_NAMES.duo, slot: 'duo' }
    })
  })
  it('never makes a second: a taken pool device is busy', () => {
    const devs = [d('A', POOL_NAMES.iphone)]
    expect(assignFromPool(devs, created, new Set(['A']), 'iphone')).toEqual({ busy: devs[0] })
  })
  it('never assigns the person’s own devices', () => {
    const devs = [d('P1', 'iPhone 17 Pro')]
    expect(assignFromPool(devs, created, new Set(), 'iphone')).toEqual({
      create: { name: POOL_NAMES.iphone, slot: 'iphone' }
    })
  })
})

describe('who made it', () => {
  const stock = new Set(['iphone 17', 'iphone 17 pro', 'ipad pro 11-inch (m5)'])
  const none = new Set<string>()
  it('numbered copies, odd names and the pool’s own are the agents’; the person’s own stock device is not', () => {
    expect(madeByAgents(d('1', 'iPhone 17 (7)'), none, stock)).toBe(true)
    expect(madeByAgents(d('2', 'Fold Audit'), none, stock)).toBe(true)
    expect(madeByAgents(d('3', 'iPhone Duo'), none, stock)).toBe(true)
    expect(madeByAgents(d('4', 'iPhone 17 Pro'), none, stock)).toBe(false)
    expect(madeByAgents(d('5', 'iPhone 17 Pro'), new Set(['5']), stock)).toBe(true)
    // Apple's names unknown: an odd name alone proves nothing
    expect(madeByAgents(d('2', 'Fold Audit'), none, new Set())).toBe(false)
  })
})

describe('prune to the pool', () => {
  const devs = [
    d('A', 'iPhone 17 (2)'),
    d('X1', 'iPhone 17 (12)'),
    d('X2', 'Fold Audit'),
    d('P1', 'iPhone 17 Pro'),
    d('B', 'iPad Pro 11-inch (M5)'),
    d('C', 'iPad Pro 11-inch (M5) (2)'),
    d('D1', 'iPhone Duo'),
    d('D2', 'iPhone Duo (4)')
  ]
  const ours = (x: PoolDevice): boolean => x.udid !== 'P1'
  it('keeps one per kind and deletes the rest, never the person’s own', () => {
    const plan = prunePlan(devs, ours, new Set())
    expect(plan.remove.map((x) => x.udid).sort()).toEqual(['C', 'D2', 'X1', 'X2'])
    expect(extrasToDelete(devs, ours, new Set()).length).toBe(4)
  })
  it('keeps the iPhone used most recently and renames it to the pool’s name', () => {
    const plan = prunePlan(devs, ours, new Set(), (u) => (u === 'X1' ? 100 : 0))
    expect(plan.rename).toEqual([{ udid: 'X1', name: 'iPhone 17' }])
    expect(plan.remove.map((x) => x.udid)).toContain('A')
    expect(plan.remove.map((x) => x.udid)).not.toContain('X1')
  })
  it('keeps what is booted or in use', () => {
    const booted = devs.map((x) => (x.udid === 'X2' ? { ...x, state: 'Booted' } : x))
    const plan = prunePlan(booted, ours, new Set(['C']))
    expect(plan.remove.map((x) => x.udid)).not.toContain('X2')
    expect(plan.remove.map((x) => x.udid)).not.toContain('C')
  })
  it('three devices stay: choosePool', () => {
    const p = choosePool(devs, ours)
    expect(Object.values(p).map((x) => x!.udid).sort()).toEqual(['B', 'D1', 'A'].sort())
  })
})

describe('releasing claims', () => {
  const now = 10_000_000
  const base = {
    claims: [
      { udid: 'U1', chatId: 'closed', at: now },
      { udid: 'U2', chatId: 'done', at: now },
      { udid: 'U3', chatId: 'idle', at: now - 31 * 60_000 },
      { udid: 'U4', chatId: 'recent', at: now - 10 * 60_000 },
      { udid: 'U5', chatId: 'working', at: now - 99 * 60_000 },
      { udid: 'U6', chatId: 'gone', at: now },
      { udid: 'U7', chatId: 'idle', at: now - 99 * 60_000 }
    ],
    booted: new Set<string>(),
    exists: (c: string) => c !== 'gone',
    closed: (c: string) => c === 'closed',
    done: (c: string) => c === 'done',
    generating: (c: string) => c === 'working',
    shown: () => false,
    now
  }
  const ids = (o = {}): string[] => claimsToRelease({ ...base, ...o }).map((c) => c.udid).sort()
  it('releases closed, done, vanished and long-idle claims; keeps recent and working ones', () => {
    expect(ids()).toEqual(['U1', 'U2', 'U3', 'U6', 'U7'])
  })
  it('never while the device is booted or shown', () => {
    expect(ids({ booted: new Set(['U1', 'U2']) })).toEqual(['U3', 'U6', 'U7'])
    expect(ids({ shown: (u: string) => u === 'U3' })).toEqual(['U1', 'U2', 'U6', 'U7'])
  })
})
