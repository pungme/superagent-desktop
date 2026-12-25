import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppKeeper } from './user-app-keep'
import { appPaths, applyData, dataBytes, readData, writeData } from './user-app-files'
import { DATA_LIMITS, PageStore, utf8Bytes } from '../shared/user-app-data'

describe('the page and main count the same', () => {
  it('in bytes, whatever the letters', () => {
    for (const s of ['', 'abc', 'é', '€uro', '日本', '👩‍🚀', '\ud800', 'a\udc00b', '\ud800\ud800\udc00'])
      expect(utf8Bytes(s)).toBe(Buffer.byteLength(s))
  })
  it('so nothing the page accepts is refused, to the last byte', () => {
    const page = new PageStore({})
    const room = DATA_LIMITS.dataBytes - 2 - 8 - 3
    page.put('d:a', '€'.repeat(Math.floor(room / 3)) + 'x'.repeat(room % 3))
    const main = applyData({}, page.changes())
    expect(main.ok && dataBytes(main.data)).toBe(DATA_LIMITS.dataBytes)
    expect(() => page.put('d:b', '1')).toThrow(/full/)
    expect(page.changes()).toEqual([])
    page.drop('d:a')
    expect(page.put('d:b', '1')).toBe(true)
  })
  it('and in entries', () => {
    const page = new PageStore({})
    for (let i = 0; i < DATA_LIMITS.dataKeys; i++) page.put(`k${i}`, '1')
    expect(() => page.put('one more', '1')).toThrow(/entries/)
    expect(page.put('k0', '2')).toBe(true)
    expect(applyData({}, page.changes()).ok).toBe(true)
  })
})

describe('a save that fails', () => {
  let disk: Record<string, object>
  let full: boolean
  let told: boolean[]
  let k: AppKeeper
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    disk = {}
    full = false
    told = []
    k = new AppKeeper({
      read: (id) => ({ ...(disk[id] as Record<string, string>) }),
      write: (id, d) => {
        if (full) throw new Error('ENOSPC')
        disk[id] = { ...d }
      },
      // What the window reads when it hears of it is what it was told.
      told: (id, u) => {
        expect(k.unsaved(id)).toBe(u)
        told.push(u)
      }
    })
  })
  afterEach(() => vi.useRealTimers())
  it('is told once, tried again, and written when it can be', () => {
    full = true
    k.save('a', { x: '1' })
    vi.advanceTimersByTime(60_000)
    expect([told, k.unsaved('a'), disk.a]).toEqual([[true], true, undefined])
    full = false
    vi.advanceTimersByTime(30_000)
    expect([told, k.unsaved('a'), disk.a]).toEqual([[true, false], false, { x: '1' }])
  })
  it('outlives its page: opened again, the entries are there', () => {
    full = true
    k.save('a', { x: '1' })
    k.release('a')
    expect({ ...k.data('a') }).toEqual({ x: '1' })
    full = false
    vi.advanceTimersByTime(30_000)
    expect(disk.a).toEqual({ x: '1' })
  })
  it('of an app that is deleted is not tried again', () => {
    full = true
    k.save('a', { x: '1' })
    k.flush('a')
    k.forget('a')
    full = false
    vi.advanceTimersByTime(60_000)
    expect(disk.a).toBeUndefined()
  })
  it('leaves what was on the disk before', () => {
    const root = mkdtempSync(join(tmpdir(), 'ukeep-'))
    const p = appPaths(root, 'aaaaaaaaaaaa')
    mkdirSync(p.files, { recursive: true })
    writeData(p, { a: '1' })
    mkdirSync(`${p.data}.tmp`)
    expect(() => writeData(p, { a: '2' })).toThrow()
    rmSync(`${p.data}.tmp`, { recursive: true, force: true })
    expect({ ...readData(p) }).toEqual({ a: '1' })
    rmSync(root, { recursive: true })
  })
})
