import { describe, it, expect, vi } from 'vitest'

/**
 * One paired device whose key will not open (its keychain item denied, or written by another
 * build) used to make allDeviceKeys throw, so every phone's hello went unanswered and the phone
 * sat on "Connecting" for good. Found on 2026-12-01 against a copy of the real store.
 */
const rows = [
  { id: 'good-1', secret: Buffer.from('a') },
  { id: 'broken', secret: Buffer.from('x') },
  { id: 'good-2', secret: Buffer.from('b') }
]
const logged: string[] = []

vi.mock('../store', () => ({
  getDb: () => ({ prepare: () => ({ all: () => rows }) })
}))
vi.mock('./conn-log', () => ({ connLog: (l: string) => void logged.push(l) }))
vi.mock('./identity', () => {
  class KeychainDeniedError extends Error {
    name = 'KeychainDeniedError'
  }
  return {
    machineId: () => 'm'.repeat(64),
    protect: (b: Buffer) => b,
    unprotect: (b: Buffer) => {
      if (b.toString() === 'x') throw new KeychainDeniedError('denied')
      return Buffer.alloc(32, b[0])
    }
  }
})

import { allDeviceKeys } from './devices'

describe('allDeviceKeys', () => {
  it('skips a device whose key will not open, and says so once', () => {
    expect(allDeviceKeys().map((d) => d.id)).toEqual(['good-1', 'good-2'])
    expect(allDeviceKeys().map((d) => d.id)).toEqual(['good-1', 'good-2'])
    expect(logged).toHaveLength(1)
    expect(logged[0]).toContain('broken')
    expect(logged[0]).toContain('KeychainDeniedError')
  })
})
