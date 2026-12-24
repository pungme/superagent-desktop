import { existsSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/** Real files, real du and lsof, in a made-up home in the temp folder. */
const h = vi.hoisted(() => ({ kv: new Map<string, string>() }))
vi.mock('electron', () => ({ app: { isPackaged: false }, ipcMain: { handle: vi.fn() } }))
vi.mock('./store', () => ({
  kvGet: (k: string) => h.kv.get(k) ?? null,
  kvSet: (k: string, v: string) => void h.kv.set(k, v),
  getFullTree: () => []
}))
vi.mock('./util', () => ({ broadcastToWindows: () => undefined }))
vi.mock('./health', () => ({ healthLog: () => undefined }))
const { cleanHome, clearProvable, deleteBigCache, deleteSupport, oldSupport } = await import('./disk-biggest')
const { cacheId } = await import('./big-caches')

const DAY = 86_400_000
let home: string
function folder(ago: number, ...rel: string[]): string {
  const dir = join(home, ...rel)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'f'), 'x'.repeat(50_000))
  const at = (Date.now() - ago) / 1000
  utimesSync(join(dir, 'f'), at, at)
  utimesSync(dir, at, at)
  return dir
}
const list = (path: string, root: string): string => {
  const c = { id: cacheId(path), path, root, app: 'x', title: 'x', bytes: 50_000, touchedAt: 0, tagged: false }
  h.kv.set('disk.biggest', JSON.stringify({ at: 0, items: [], caches: [c] }))
  return c.id
}

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'clean-home-')))
  h.kv.clear()
  process.env.COVE_USER_DATA = '/tmp/x'
  process.env.COVE_E2E_CLEAN_HOME = home
})

it('a test run never looks at or deletes in the real home', () => {
  expect(cleanHome()).toBe(home)
  delete process.env.COVE_E2E_CLEAN_HOME
  expect(cleanHome()).toBeNull()
  process.env.COVE_E2E_CLEAN_HOME = process.env.HOME
  expect(cleanHome()).toBeNull()
})

describe('what the clean-up agent’s clear does', () => {
  it('empties a package manager’s old downloads and keeps the folder', async () => {
    const dir = folder(3 * DAY, '.npm', '_cacache')
    expect(await clearProvable(list(dir, join(home, '.npm')))).toHaveProperty('freed')
    expect([existsSync(dir), existsSync(join(dir, 'f'))]).toEqual([true, false])
  })
  it('refuses another app’s cache, which the person’s own click deletes', async () => {
    const dir = folder(3 * DAY, 'Library', 'Caches', 'Supercut')
    const id = list(dir, join(home, 'Library', 'Caches'))
    expect(await clearProvable(id)).toEqual({ refused: 'only the person may decide this one' })
    expect(existsSync(join(dir, 'f'))).toBe(true)
    expect((await deleteBigCache(id)).ok).toBe(true)
    expect(existsSync(join(dir, 'f'))).toBe(false)
  })
  it('refuses what was used since it was listed, and an id nobody listed', async () => {
    const dir = folder(60_000, '.npm', '_cacache')
    expect(await clearProvable(list(dir, join(home, '.npm')))).toHaveProperty('refused')
    expect(await clearProvable('nope')).toHaveProperty('refused')
    expect(existsSync(join(dir, 'f'))).toBe(true)
  })
})

describe('old iOS DeviceSupport folders', () => {
  const at = ['Library', 'Developer', 'Xcode', 'iOS DeviceSupport']
  it('lists only version folders untouched for a month, and deletes only one of those', async () => {
    const old = folder(60 * DAY, ...at, 'iPhone15,2 26.1 (23B85)')
    const fresh = folder(2 * DAY, ...at, 'iPhone18,1 27.1 (24B75)')
    const other = folder(60 * DAY, ...at, 'my stuff')
    symlinkSync(other, join(home, ...at, 'iPhone1,1 1.0 (1A1)'))
    expect((await oldSupport()).map((s) => s.name)).toEqual(['iPhone15,2 26.1 (23B85)'])
    for (const p of [fresh, other, home]) expect(await deleteSupport(cacheId(p))).toHaveProperty('refused')
    expect(await deleteSupport(cacheId(old))).toHaveProperty('freed')
    expect([existsSync(old), existsSync(fresh), existsSync(other)]).toEqual([false, true, true])
  })
})
