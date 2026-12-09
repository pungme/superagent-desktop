import { describe, expect, it, vi } from 'vitest'

vi.mock('../state', () => ({ useStore: () => undefined }))

import { busyKey, pickOf } from './use-live-store'

type S = Parameters<typeof busyKey>[0]
const state = (over: Partial<Record<string, unknown>>): S => over as unknown as S

describe('pickOf', () => {
  it('keeps only the entries of the given chats', () => {
    const rec = { '1': 'x', '3': 'y', '9': 'z' }
    expect(pickOf(rec, ['1', '2', '3'])).toEqual({ '1': 'x', '3': 'y' })
    expect(pickOf(rec, [])).toEqual({})
  })
})

describe('busyKey', () => {
  const b = (generating: boolean, turnActive: boolean, background = 0): object => ({
    generating,
    turnActive,
    background
  })
  it('names the chats that keep a view mounted, and only those', () => {
    const s = state({
      busy: { a: b(true, false), b: b(false, false), c: b(false, true), d: b(false, false, 2) }
    })
    expect(busyKey(s)).toBe('a,c,d,')
  })
  it('does not change when only a step changes (so subscribers stay quiet)', () => {
    const one = state({ busy: { a: { ...b(true, true), step: 'one' } } })
    const two = state({ busy: { a: { ...b(true, true), step: 'two' } } })
    expect(busyKey(one)).toBe(busyKey(two))
  })
})
