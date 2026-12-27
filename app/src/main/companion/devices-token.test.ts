import { describe, it, expect, vi } from 'vitest'

/** The phone's bearer token against its stored hash: constant time, and never a throw. */
const rows = new Map<string, { tokenHash: string }>()
const compare = vi.hoisted(() => vi.fn())

vi.mock('crypto', async (importOriginal) => {
  const real = await importOriginal<typeof import('crypto')>()
  compare.mockImplementation(real.timingSafeEqual)
  return { ...real, timingSafeEqual: compare }
})
vi.mock('../store', () => ({
  getDb: () => ({ prepare: () => ({ get: (id: string) => rows.get(id) }) })
}))
vi.mock('./conn-log', () => ({ connLog: () => undefined }))
vi.mock('./identity', () => ({ machineId: () => '', protect: () => null, unprotect: () => null }))

import { hashToken } from './crypto'
import { tokenMatches } from './devices'

describe('tokenMatches', () => {
  it('takes the right token and refuses others, through timingSafeEqual', () => {
    rows.set('p', { tokenHash: hashToken('right') })
    expect(tokenMatches('p', 'right')).toBe(true)
    expect(tokenMatches('p', 'wrong')).toBe(false)
    expect(tokenMatches('p', '')).toBe(false)
    expect(compare).toHaveBeenCalledTimes(3)
  })

  it('a stored hash of another length is no match, not a throw', () => {
    for (const bad of ['', 'ab', hashToken('right') + 'ff', 'not hex']) {
      rows.set('p', { tokenHash: bad })
      expect(tokenMatches('p', 'right')).toBe(false)
    }
  })

  it('an unknown phone never matches', () => {
    expect(tokenMatches('nobody', 'right')).toBe(false)
  })
})
