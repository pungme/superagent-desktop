import type Database from 'better-sqlite3'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'

/** The store's long reads: answered by the thread, and still answered when it dies. */
let dir: string
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'store-reader-'))
  const js = (name: string, body: string): void =>
    writeFileSync(join(dir, name), `const { parentPort: p, workerData } = require('worker_threads');${body}`)
  js('echo.js', `p.on('message', (m) => p.postMessage({ id: m.id, result: [workerData.path, m.name, m.args] }))`)
  js('throws.js', `p.on('message', (m) => p.postMessage({ id: m.id, error: 'no such table' }))`)
  js('silent.js', `p.on('message', () => {})`)
  js('dies.js', `p.on('message', () => process.exit(1))`)
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

/** A store whose only read is the one for `chatsMentioning`. */
const asked = vi.fn(() => [{ chatId: 'here' }])
const db = { name: '/x/cove.db', prepare: () => ({ all: asked }) } as unknown as Database.Database

let mod: typeof import('./store-reader')
beforeEach(async () => {
  vi.resetModules()
  asked.mockClear()
  mod = await import('./store-reader')
})
afterEach(() => mod.endStoreReads())
const ask = (): Promise<unknown> => mod.readStore(db, 'chatsMentioning', 'word')

it('reads here without a thread (unit tests)', async () => {
  expect(await ask()).toEqual(['here'])
})

it('asks the thread, which opens the same file, and leaves main alone', async () => {
  mod.startStoreReads(join(dir, 'echo.js'))
  expect(await Promise.all([ask(), ask()])).toEqual(Array(2).fill(['/x/cove.db', 'chatsMentioning', ['word']]))
  expect(asked).not.toHaveBeenCalled()
})

it('a read that fails says so', async () => {
  mod.startStoreReads(join(dir, 'throws.js'))
  await expect(ask()).rejects.toThrow('no such table')
})

it('a thread that dies, or was never built, loses no answer', async () => {
  mod.startStoreReads(join(dir, 'dies.js'))
  for (let i = 0; i < 5; i++) expect(await ask()).toEqual(['here'])
  mod.startStoreReads(join(dir, 'missing.js'))
  expect(await ask()).toEqual(['here'])
})

it('a store opened again answers what was still asked', async () => {
  mod.startStoreReads(join(dir, 'silent.js'))
  const open = ask()
  mod.endStoreReads()
  expect(await open).toEqual(['here'])
})
