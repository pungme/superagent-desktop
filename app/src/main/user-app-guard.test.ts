import Database from 'better-sqlite3'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

/** Who may read a stranger's app: its own shut-in chat, and nobody else (review 2026-12-28, F1). */
const h = vi.hoisted(() => ({ root: '', db: null as unknown }))
vi.mock('electron', () => ({ app: { getPath: () => h.root } }))
vi.mock('./store', () => ({
  getDb: () => {
    if (h.db === 'throws') throw new Error('not open')
    return h.db
  }
}))
import { addAppRow, ensureUserApps } from './user-apps-store'
import { receivedChatScope, strangersAppRefusal, strangersFileRefusal } from './user-app-guard'

const THEIRS = 'aaaaaaaaaaaa'
const MINE = 'bbbbbbbbbbbb'
beforeEach(() => {
  h.root = mkdtempSync(join(tmpdir(), 'app-guard-'))
  const db = new Database(':memory:')
  ensureUserApps(db)
  const base = { name: 'x', icon: 'app', color: 'blue', spaceId: null, createdAt: 1 } as const
  addAppRow(db, { ...base, id: THEIRS, chatId: 'theirs', origin: 'received' })
  addAppRow(db, { ...base, id: MINE, chatId: 'mine' })
  h.db = db
  for (const id of [THEIRS, MINE]) mkdirSync(join(h.root, 'apps', id, 'files'), { recursive: true })
})
afterEach(() => rmSync(h.root, { recursive: true, force: true }))

it('only its own chat reads a stranger’s app', () => {
  const a = { origin: 'received', chatId: 'theirs' }
  expect(strangersAppRefusal(a, 'theirs')).toBeNull()
  for (const c of ['mine', 'some-project-chat', '', null, undefined])
    expect(strangersAppRefusal(a, c)).toBeTruthy()
  expect(strangersAppRefusal({ origin: 'made', chatId: 'mine' }, 'some-project-chat')).toBeNull()
})

it('nor by a path, an address or a link to its files', () => {
  const file = join(h.root, 'apps', THEIRS, 'files')
  symlinkSync(file, join(h.root, 'innocent'))
  for (const p of [
    join(file, 'index.html'),
    `file://${file}/index.html`,
    `file://localhost${file.replace('apps', '%61pps')}/index.html?x#y`,
    `${h.root}/apps/./${THEIRS}/files`,
    `${h.root}/apps/${MINE}/../${THEIRS.toUpperCase()}/files`,
    join(h.root, 'innocent'),
    ['/tmp/ok.png', join(file, 'index.html')]
  ]) {
    expect(strangersFileRefusal(p, 'some-project-chat'), String(p)).toBeTruthy()
  }
  for (const p of [
    join(h.root, 'apps', MINE, 'files/index.html'),
    'https://example.com/apps/list',
    undefined,
    '%'
  ])
    expect(strangersFileRefusal(p, 'some-project-chat'), String(p)).toBeNull()
})

it('a list of apps that cannot be read means no tools, and no way in', () => {
  for (const db of ['throws', undefined, null, {}]) {
    h.db = db
    expect(receivedChatScope('any')).toBe('chat')
    expect(strangersFileRefusal(`/x/apps/${MINE}/files/index.html`, 'any')).toBeTruthy()
  }
  expect(receivedChatScope(undefined)).toBeUndefined()
})
