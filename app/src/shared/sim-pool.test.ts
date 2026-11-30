import { describe, expect, it } from 'vitest'
import { POOL_NAMES, assignFromPool, extrasToDelete, slotOf, type PoolDevice } from './sim-pool'

const d = (udid: string, name: string, state = 'Shutdown'): PoolDevice => ({ udid, name, state })
const created = new Set(['A', 'B', 'C', 'X1', 'X2'])

describe('pool', () => {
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
    const devs = [d('A', POOL_NAMES.iphone), d('X1', 'iPhone (2)')]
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

describe('extras', () => {
  const devs = [
    d('A', POOL_NAMES.iphone),
    d('X1', 'iPhone (2)'),
    d('X2', 'Fold Audit'),
    d('P1', 'iPhone 17 Pro'),
    d('B', POOL_NAMES.ipad)
  ]
  it('deletes created extras beyond the pool, never the pool or the person’s', () => {
    expect(extrasToDelete(devs, created, new Set()).map((x) => x.udid).sort()).toEqual(['X1', 'X2'])
  })
  it('keeps extras someone uses, and booted ones', () => {
    expect(extrasToDelete(devs, created, new Set(['X1'])).map((x) => x.udid)).toEqual(['X2'])
    const booted = devs.map((x) => (x.udid === 'X2' ? { ...x, state: 'Booted' } : x))
    expect(extrasToDelete(booted, created, new Set()).map((x) => x.udid)).toEqual(['X1'])
  })
  it('with the exact-named pool device present, an older numbered one is the extra', () => {
    const l = [d('X1', 'Superagent iPhone (2)'), d('A', POOL_NAMES.iphone)]
    expect(extrasToDelete(l, created, new Set()).map((x) => x.udid)).toEqual(['X1'])
  })
})
