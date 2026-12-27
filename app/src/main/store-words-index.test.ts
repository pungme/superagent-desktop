import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'words-index-'))
vi.mock('electron', () => ({
  app: { getPath: () => dir, isPackaged: false, on: () => undefined },
  ipcMain: { handle: () => undefined, on: () => undefined },
  BrowserWindow: { getAllWindows: () => [] },
  webContents: { getAllWebContents: () => [] },
  powerMonitor: { on: () => undefined }
}))

/**
 * A count over one long chat read every row of its history on the main thread: 3.2 s with the file out of
 * the Mac's cache (2026-12-27). Time is not testable here, the plan is: these never walk a chat's tool rows.
 */
let store: typeof import('./store')
beforeAll(async () => {
  store = await import('./store')
  store.initStore()
  const db = store.getDb()
  db.pragma('foreign_keys = OFF')
  const add = db.prepare(
    'INSERT INTO chat_events (chatId, seq, ts, kind, data) VALUES (?, ?, 1, ?, ?)'
  )
  let seq = 0
  add.run('c', ++seq, 'user', JSON.stringify({ text: 'a notice', system: true }))
  add.run('c', ++seq, 'user', JSON.stringify({ text: 'Fix the header' }))
  for (let i = 0; i < 50; i++) add.run('c', ++seq, 'tool', '{"name":"Bash"}')
  add.run('c', ++seq, 'tool', '{"agentStatus":{"state":"done"}}')
  add.run('c', ++seq, 'assistant', JSON.stringify({ text: 'Fixed.' }))
  add.run('other', 1, 'user', JSON.stringify({ text: 'elsewhere' }))
})
afterAll(() => {
  store.getDb().close()
  rmSync(dir, { recursive: true, force: true })
})

/** Every statement the calls prepare, with how SQLite would run it. */
function plansOf(run: () => unknown): string[] {
  const db = store.getDb()
  const seen: string[] = []
  const spy = vi.spyOn(db, 'prepare')
  run()
  for (const [sql] of spy.mock.calls)
    if (/chat_events/.test(sql) && !/MAX\(seq\)/.test(sql)) seen.push(sql)
  spy.mockRestore()
  return seen.map((sql) =>
    (
      db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...Array(sql.split('?').length - 1).fill(1)) as {
        detail: string
      }[]
    )
      .map((r) => r.detail)
      .join(' | ')
  )
}

it('counts what was said from the index alone', () => {
  const plans = plansOf(() => expect(store.countWords('c', 0, 1000)).toBe(3))
  expect(plans).toHaveLength(1)
  expect(plans[0]).toContain('COVERING INDEX chat_events_words')
  expect(store.countWords('c', 2, 1000)).toBe(1)
  expect(store.countWords('c', 0, 2)).toBe(2)
})

it('finds the first words and the last ones without reading the tool rows between', () => {
  const plans = plansOf(() => {
    expect(store.firstUserText('c')).toBe('Fix the header')
    expect(store.lastChatPreview('c')).toBe('Fixed.')
    expect(store.tailChatTexts('c', 10).map((r) => r.kind)).toEqual([
      'user',
      'user',
      'tool',
      'assistant'
    ])
  })
  expect(plans.length).toBeGreaterThanOrEqual(3)
  for (const p of plans) expect(p).toMatch(/USING (COVERING )?INDEX chat_events_(said|words)/)
})

it('opens a store that has them already, and keeps them right for new events', () => {
  store.initStore()
  store.getDb().pragma('foreign_keys = OFF')
  store.getDb().prepare("INSERT INTO chat_events VALUES ('c', 999, 1, 'assistant', '{}')").run()
  expect(store.countWords('c', 0, 1000)).toBe(4)
})

it('opens the store, with the same answers, when the indexes cannot be built', () => {
  const db = store.getDb()
  // Something in the way, as a full disk or a damaged page would be: building throws.
  db.exec(
    'DROP INDEX chat_events_said; DROP INDEX chat_events_words; CREATE TABLE chat_events_said (x)'
  )
  expect(() => store.initStore()).not.toThrow()
  expect(store.countWords('c', 0, 1000)).toBe(4)
  expect(store.firstUserText('c')).toBe('Fix the header')
  // The next start tries again.
  store.getDb().exec('DROP TABLE chat_events_said')
  store.initStore()
  const n = store
    .getDb()
    .prepare(
      "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'index' AND name LIKE 'chat_events_%'"
    )
    .get()
  expect(n).toEqual({ n: 2 })
})
