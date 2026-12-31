import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AppMacStore, RETRY_MS } from './app-mac-store'

/** A made-up cipher and count: nothing here reaches the Keychain. */
const plain = { seal: (t: string) => Buffer.from(t), open: (b: Buffer) => b.toString() }
let dir = ''
let count: number | null = null
let countWorks = true
let told = 0
const gens = { read: () => count, write: (n: number) => (countWorks ? ((count = n), true) : false) }
const open = (): AppMacStore => new AppMacStore(join(dir, 'v'), () => plain, gens, () => told++)
const yes = { mark: 'm', folder: null, at: 1 }
/** The disk refuses the file. */
const block = (on: boolean): void => (on ? void mkdirSync(join(dir, 'v.tmp')) : rmSync(join(dir, 'v.tmp'), { recursive: true }))

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  dir = mkdtempSync(join(tmpdir(), 'mac-store-'))
  count = null
  countWorks = true
  told = 0
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

it('taken back stays so after a restart: nothing fails', () => {
  const s = open()
  expect(s.allow('a', yes)).toBe(true)
  expect(open().grant('a')).toMatchObject(yes)
  s.takeBack('a')
  expect(s.unsaved('a')).toBe(false)
  expect(open().grant('a')).toBeNull()
})
it('the file cannot be written: the count alone makes the old one worthless, and it is written later', () => {
  const s = open()
  s.allow('a', yes)
  s.allow('b', yes)
  block(true)
  s.takeBack('a')
  expect(s.unsaved('a')).toBe(false)
  expect(open().grant('a')).toBeNull()
  block(false)
  vi.advanceTimersByTime(RETRY_MS)
  // The other app's yes is back with the file.
  expect(open().grant('a')).toBeNull()
  expect(open().grant('b')).toMatchObject(yes)
})
it('the count cannot be raised: the file alone holds it, and the count follows', () => {
  const s = open()
  s.allow('a', yes)
  const was = count
  countWorks = false
  s.takeBack('a')
  expect(s.unsaved('a')).toBe(false)
  expect(open().grant('a')).toBeNull()
  expect(count).toBe(was)
  countWorks = true
  vi.advanceTimersByTime(RETRY_MS)
  expect(count).toBeGreaterThan(was!)
})
it('neither can be written: off now, it says that it is only for now, tries again, and then holds', () => {
  const s = open()
  s.allow('a', yes)
  countWorks = false
  block(true)
  s.takeBack('a')
  expect(s.grant('a')).toBeNull()
  expect(s.unsaved('a')).toBe(true)
  vi.advanceTimersByTime(RETRY_MS * 3)
  expect(s.unsaved('a')).toBe(true)
  // This is what the person is told: a restart now would bring it back.
  expect(open().grant('a')).toMatchObject(yes)
  countWorks = true
  vi.advanceTimersByTime(RETRY_MS)
  expect(s.unsaved('a')).toBe(false)
  expect(told).toBe(1)
  expect(open().grant('a')).toBeNull()
  block(false)
  vi.advanceTimersByTime(RETRY_MS)
  expect(existsSync(join(dir, 'v'))).toBe(true)
  expect(vi.getTimerCount()).toBe(0)
})
it('a count that throws is a count that was not raised', () => {
  const s = open()
  s.allow('a', yes)
  vi.spyOn(gens, 'write').mockImplementation(() => {
    throw new Error('Keychain')
  })
  s.takeBack('a')
  expect(open().grant('a')).toBeNull()
})
