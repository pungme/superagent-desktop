import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * A paired phone's secret travelled in a QR code / link: it is replaced after pairing and every
 * 30 days (beginRekey / commitRekey), and a phone unused for 90 days has to pair again.
 */
interface Row {
  id: string
  secret: Buffer
  nextSecret: Buffer | null
  rotatedAt: number | null
}
const rows = new Map<string, Row>()

vi.mock('../store', () => ({
  getDb: () => ({
    prepare: (sql: string) => ({
      get: (id: string) => rows.get(id),
      all: () => [...rows.values()],
      run: (...a: unknown[]) => {
        if (sql.startsWith('UPDATE devices SET nextSecret')) {
          rows.get(a[1] as string)!.nextSecret = a[0] as Buffer
        } else if (sql.startsWith('UPDATE devices SET secret = nextSecret')) {
          const r = rows.get(a[1] as string)
          if (r?.nextSecret) {
            r.secret = r.nextSecret
            r.nextSecret = null
            r.rotatedAt = a[0] as number
          }
        }
      }
    })
  })
}))
vi.mock('./conn-log', () => ({ connLog: () => undefined }))
vi.mock('./identity', () => ({
  machineId: () => 'm'.repeat(64),
  protect: (b: Buffer) => b,
  unprotect: (b: Buffer) => b
}))

import {
  allDeviceKeys,
  beginRekey,
  commitRekey,
  deviceExpired,
  DEVICE_IDLE_MS,
  ROTATE_EVERY_MS
} from './devices'

const old = Buffer.alloc(32, 1)
beforeEach(() => {
  rows.clear()
  rows.set('p', { id: 'p', secret: old, nextSecret: null, rotatedAt: null })
})

describe('secret rotation', () => {
  it('a fresh pairing is rotated at its first hello; both secrets open until the phone uses the new one', () => {
    const next = beginRekey('p')!
    expect(next).toHaveLength(32)
    expect(next.equals(old)).toBe(false)
    const keys = allDeviceKeys()
    expect(keys.map((k) => !!k.next)).toEqual([false, true])
    commitRekey('p', 1000)
    expect(rows.get('p')!.secret.equals(next)).toBe(true)
    expect(rows.get('p')!.nextSecret).toBeNull()
    expect(allDeviceKeys()).toHaveLength(1)
  })

  it('is not rotated again until 30 days have passed', () => {
    beginRekey('p')
    commitRekey('p', 1000)
    expect(beginRekey('p', 1000 + ROTATE_EVERY_MS - 1)).toBeNull()
    expect(beginRekey('p', 1000 + ROTATE_EVERY_MS + 1)).not.toBeNull()
  })

  it('an unknown device is not rotated', () => {
    expect(beginRekey('nobody')).toBeNull()
  })
})

describe('idle phones', () => {
  it('has to pair again after 90 days without a hello, counted from pairing when it never said hello', () => {
    const now = 10 * DEVICE_IDLE_MS
    expect(deviceExpired({ lastSeenAt: now - DEVICE_IDLE_MS + 1000, createdAt: 0 }, now)).toBe(false)
    expect(deviceExpired({ lastSeenAt: now - DEVICE_IDLE_MS - 1000, createdAt: 0 }, now)).toBe(true)
    expect(deviceExpired({ lastSeenAt: null, createdAt: now - 1000 }, now)).toBe(false)
    expect(deviceExpired({ lastSeenAt: null, createdAt: 0 }, now)).toBe(true)
  })
})
