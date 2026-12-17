import { describe, expect, it } from 'vitest'
import { dotAvailableFor } from './dot-gate'

describe('dotAvailableFor', () => {
  it('is off on a stable build', () => {
    expect(dotAvailableFor('2.1.23')).toBe(false)
    expect(dotAvailableFor('2.1.23', '0')).toBe(false)
    expect(dotAvailableFor('')).toBe(false)
    expect(dotAvailableFor(undefined)).toBe(false)
  })
  it('is on in a beta build', () => {
    expect(dotAvailableFor('2.1.23-beta.1')).toBe(true)
    expect(dotAvailableFor('2.1.24-BETA.12')).toBe(true)
  })
  it('is on for a test about the Dot', () => {
    expect(dotAvailableFor('2.1.23', '1')).toBe(true)
  })
})
