import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * The first start of the version that keeps the old transcripts' counts, on a full disk: the app's own
 * store opens, Statistics is right, and the next start with room sets the counts up. Only the
 * transcripts' worker is stood in for; the disk is full because the store may not take one page more.
 */
const h = vi.hoisted(() => ({ dir: '', full: false, log: [] as string[] }))
vi.mock('electron', () => ({
  app: { getPath: () => h.dir, getVersion: () => '0.0.0', on: () => undefined },
  ipcMain: { handle: () => undefined, on: () => undefined },
  BrowserWindow: { getAllWindows: () => [] }
}))
vi.mock('./util', () => ({ broadcastToWindows: () => undefined }))
vi.mock('./health', () => ({ healthLog: (l: string) => void h.log.push(l) }))
vi.mock('./transcripts', async (orig) => ({
  ...(await orig<typeof import('./transcripts')>()),
  initTranscripts: () => undefined
}))
vi.mock('better-sqlite3', async (orig) => {
  const Real = (await orig<{ default: typeof import('better-sqlite3') }>()).default
  return {
    // `max_page_count` below the size of the file means its size now: the next new page is SQLITE_FULL.
    default: function (...a: ConstructorParameters<typeof Real>) {
      const db = new Real(...a)
      if (h.full) db.pragma('max_page_count = 1')
      return db
    }
  }
})
h.dir = mkdtempSync(join(tmpdir(), 'cove-full-disk-'))
const store = await import('./store')

const DAY = 86_400_000
const at = Date.now() - 3 * DAY
const messages = async (): Promise<unknown> => {
  const p = (await store.getDashboard(14)) as { totals: { messages: number; turns: number } }
  return [p.totals.messages, p.totals.turns]
}
const setUp = (): unknown[] =>
  store.getDb().prepare("SELECT name FROM sqlite_master WHERE name LIKE 'chat_counts%' ORDER BY name").pluck().all()

beforeAll(() => {
  store.initStore()
  const project = store.createWorkspace(store.createGroup('Work'), 'demo', h.dir)
  const items = ['user', 'assistant', 'assistant'].map((role, i) => ({ kind: 'msg', msg: { role, at: at + i } }))
  store.getDb().prepare('INSERT INTO chat_data VALUES (?, ?)').run(store.createChat(project), JSON.stringify(items))
  // The store as the version before left it, with no free page inside.
  store.getDb().exec('DROP TABLE chat_counts')
  for (const t of ['new', 'changed', 'gone'])
    store.getDb().exec(`DROP TRIGGER IF EXISTS chat_counts_${t}`)
  store.getDb().exec('VACUUM')
})
afterAll(() => {
  store.getDb().close()
  rmSync(h.dir, { recursive: true, force: true })
})

it('opens on a full disk, Statistics is right, and the next start with room sets it up', async () => {
  h.full = true
  expect(() => store.initStore()).not.toThrow()
  expect(h.log.join('\n')).toMatch(/counts not set up: database or disk is full/)
  // All or nothing: a table without its triggers would keep stale counts.
  expect(setUp()).toEqual([])
  expect(await messages()).toEqual([3, 2])

  h.full = false
  h.log.length = 0
  store.initStore()
  expect(h.log).toEqual([])
  expect(setUp()).toEqual(['chat_counts', 'chat_counts_changed', 'chat_counts_gone', 'chat_counts_new'])
  expect(await messages()).toEqual([3, 2])
  expect(store.getDb().prepare('SELECT messages FROM chat_counts').pluck().all()).toEqual([3])
  expect(await messages()).toEqual([3, 2])
})
