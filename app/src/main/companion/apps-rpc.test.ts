import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

/** The phone's door to the person's own apps, on a real store and real folders. */
const h = vi.hoisted(() => ({ dir: '', db: null as unknown, full: false }))
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] }, WebContentsView: class {}, session: {}, app: { getPath: () => h.dir } }))
vi.mock('../store', () => ({ getDb: () => h.db }))
vi.mock('../browser', () => ({ withoutStealingFocus: (f: () => unknown) => f(), toWindowPixels: () => ({}) }))
vi.mock('../keyboard-owner', () => ({ watchPlace: () => undefined }))
vi.mock('../user-app-mac', () => ({ callHelper: () => undefined, exampleOf: () => undefined, strictPage: () => false }))
vi.mock('../overlay-stack', () => ({ raiseOverlays: () => undefined }))
vi.mock('../pane-guard', () => ({ clampToContent: () => ({}) }))
vi.mock('../user-app-files', async (actual) => {
  const real = await actual<typeof import('../user-app-files')>()
  return {
    ...real,
    writeData: (...a: Parameters<typeof real.writeData>) => {
      if (h.full) throw new Error('ENOSPC')
      real.writeData(...a)
    }
  }
})

const { addAppRow, ensureUserApps, setAppRow } = await import('../user-apps-store')
const { setUserAppsRoot } = await import('../user-app-view')
const { appsRpc } = await import('./apps-rpc')
const { hashOf } = await import('./apps-core')

const MINE = 'aaaaaaaaaaaa'
const THEIRS = 'bbbbbbbbbbbb'
const call = async (method: string, params?: unknown): Promise<any> => appsRpc(method, params, 'phone')
const save = (id: string, changes: unknown, more = {}): Promise<any> =>
  call('apps.save', { id, save: 's', part: 0, of: 1, text: JSON.stringify(changes), ...more })
const kept = (id: string): unknown => JSON.parse(readFileSync(join(h.dir, 'apps', id, 'data.json'), 'utf8'))

beforeAll(() => {
  h.dir = realpathSync(mkdtempSync(join(tmpdir(), 'phone-apps-rpc-')))
  const db = new Database(':memory:')
  h.db = db
  ensureUserApps(db)
  setUserAppsRoot(join(h.dir, 'apps'))
  for (const [id, name, origin] of [[MINE, 'Freezer', 'ours'], [THEIRS, 'Secret plan', 'received'], ['cccccccccccc', 'Unknown', 'odd']] as const) {
    mkdirSync(join(h.dir, 'apps', id, 'files'), { recursive: true })
    writeFileSync(join(h.dir, 'apps', id, 'files', 'index.html'), '<p>' + name)
    writeFileSync(join(h.dir, 'apps', id, 'data.json'), '{"d:items":"[1]"}')
    addAppRow(db, { id, name, icon: 'food', color: 'blue', chatId: 'c' + id, spaceId: null, createdAt: 1, origin: origin as never })
  }
})
afterAll(() => rmSync(h.dir, { recursive: true, force: true }))

describe('apps on the phone', () => {
  it('leaves the methods of others alone', async () => {
    expect(await call('tree.list')).toBeNull()
  })
  it('lists the own ones and only counts what others made', async () => {
    const r = await call('apps.list')
    expect(r.result).toEqual({ apps: [{ id: MINE, name: 'Freezer', icon: 'food', color: 'blue', spaceId: null }], others: 2 })
    expect(JSON.stringify(r)).not.toMatch(/Secret|Unknown|bbbb|cccc/)
  })
  it('gives nothing of a received app, or of one whose origin is not known, whatever is asked', async () => {
    for (const id of [THEIRS, 'cccccccccccc'])
      for (const [m, p] of [
        ['apps.open', { id }],
        ['apps.state', { id }],
        ['apps.piece', { id, hash: hashOf('<p>Secret plan'), offset: 0, path: 'index.html' }],
        ['apps.piece', { id, hash: hashOf('{"d:items":"[1]"}'), offset: 0 }],
        ['apps.save', { id, save: 's', part: 0, of: 1, text: '[["d:items","[]",null]]' }]
      ] as const)
        expect(await call(m, p)).toMatchObject({ ok: false, error: { code: 'unavailable' } })
    expect(kept(THEIRS)).toEqual({ 'd:items': '[1]' })
  })
  it('neither names nor opens the ones Superagent draws itself, and says of none that others made it', async () => {
    const before = (await call('apps.list')).result
    for (const [id, catalogId] of [['dddddddddddd', 'inbox'], ['eeeeeeeeeeee', 'meetings']] as const) {
      mkdirSync(join(h.dir, 'apps', id, 'files'), { recursive: true })
      writeFileSync(join(h.dir, 'apps', id, 'files', 'index.html'), '<p>drawn')
      addAppRow(h.db as never, { id, name: catalogId, icon: 'food', color: 'blue', chatId: 'c' + id, spaceId: null, createdAt: 1, origin: 'ours' })
      setAppRow(h.db as never, id, { catalogId })
      for (const m of ['apps.open', 'apps.state']) expect(await call(m, { id })).toMatchObject({ ok: false, error: { code: 'unavailable' } })
      expect(await call('apps.piece', { id, hash: hashOf('<p>drawn'), offset: 0, path: 'index.html' })).toMatchObject({ ok: false, error: { code: 'unavailable' } })
      expect(await save(id, [['d:x', '1', null]])).toMatchObject({ ok: false, error: { code: 'unavailable' } })
      expect(existsSync(join(h.dir, 'apps', id, 'data.json'))).toBe(false)
    }
    expect((await call('apps.list')).result).toEqual(before)
  })
  it('refuses what is no app', async () => {
    for (const id of ['../../etc', 'zzzzzzzzzzzz', '', 5]) expect((await call('apps.open', { id })).ok).toBe(false)
    expect((await call('apps.delete', { id: MINE }))).toBeNull()
  })
  it('opens, saves to the disk before it says so, and answers a repeat the same', async () => {
    const o = (await call('apps.open', { id: MINE })).result
    expect(Buffer.from(o.files[0].body, 'base64').toString()).toBe('<p>Freezer')
    const change = [['d:items', '[1,2]', hashOf('[1]')]]
    const { rev } = o.data
    const a = await save(MINE, change)
    expect(a.result).toMatchObject({ saved: true, was: rev })
    expect(kept(MINE)).toEqual({ 'd:items': '[1,2]' })
    expect((await save(MINE, change)).result).toEqual({ ...a.result, was: a.result.data })
    expect((await call('apps.state', { id: MINE })).result).toMatchObject({ data: a.result.data, unsaved: false })
    expect(a.result.data).not.toBe(o.data.rev)
  })
  it('does not write over a newer entry', async () => {
    expect((await save(MINE, [['d:items', '[9]', hashOf('[1]')]])).result).toEqual({ conflict: ['d:items'] })
    expect(kept(MINE)).toEqual({ 'd:items': '[1,2]' })
  })
  it('says not saved while the disk is full, and saved when it was written after all', async () => {
    h.full = true
    const c = [['d:items', '[1,2,3]', hashOf('[1,2]')]]
    expect((await save(MINE, c)).result).toEqual({ unsaved: true })
    expect((await call('apps.state', { id: MINE })).result.unsaved).toBe(true)
    expect(kept(MINE)).toEqual({ 'd:items': '[1,2]' })
    h.full = false
    expect((await save(MINE, c)).result.saved).toBe(true)
    expect(kept(MINE)).toEqual({ 'd:items': '[1,2,3]' })
    expect(existsSync(join(h.dir, 'apps', MINE, 'data.json.tmp'))).toBe(false)
  })
})
