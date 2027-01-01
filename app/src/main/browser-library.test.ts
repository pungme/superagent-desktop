import Database from 'better-sqlite3'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  on: new Map<string, (e: unknown, ...a: unknown[]) => unknown>(),
  window: null as unknown
}))
vi.mock('electron', () => ({
  ipcMain: {
    on: (c: string, f: never) => h.on.set(c, f),
    handle: (c: string, f: never) => h.on.set(c, f)
  },
  BrowserWindow: { fromWebContents: () => h.window }
}))
vi.mock('./util', () => ({ broadcastToWindows: vi.fn() }))

import {
  allBookmarks,
  clearHistory,
  ensureBrowserLibrary,
  forgetTabs,
  keepTabPrivate,
  mayStartWith,
  recordPage,
  registerBrowserLibraryIpc,
  removeBookmark,
  removeFolder,
  removeVisits,
  saveBookmark,
  saveFolder,
  searchBookmarks,
  visits
} from './browser-library'
import { copyStores, stripCopiedCompanion } from './data-copy'
import { registerDesktopIpc } from './desktop'
import { endIncognito, noteIncognito, resetIncognito } from './incognito-ids'

const HISTORY = `CREATE TABLE history (url TEXT PRIMARY KEY, title TEXT, visitCount INTEGER NOT NULL DEFAULT 1, lastVisit INTEGER NOT NULL);
  CREATE TABLE chats (id TEXT PRIMARY KEY, incognito INTEGER NOT NULL DEFAULT 0);
  INSERT INTO chats VALUES ('open', 0), ('secret', 1);
  CREATE TABLE workspaces (id TEXT PRIMARY KEY); INSERT INTO workspaces VALUES ('ws'), ('__desktop_chat__');
  CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);`
let db: Database.Database
beforeEach(() => {
  db = new Database(':memory:')
  db.exec(HISTORY)
  ensureBrowserLibrary(db)
})
const G = 'https://garden.test/'
const visit = (url: string, at: number, title = '', paneId = 'ws::open'): void =>
  recordPage(db, { url, title, at, paneId, visited: true })
const history = (): unknown[] => db.prepare('SELECT url, title, visitCount AS n, lastVisit AS last FROM history ORDER BY url').all()

describe('history', () => {
  it('counts a visit once; a later title neither counts nor brings a removed page back', () => {
    visit(G, 10)
    const title = (t: string): void => recordPage(db, { url: G, title: t, at: 11, paneId: 'ws::open', visited: false })
    title('Garden')
    title('(1) Garden')
    expect(history()).toEqual([{ url: G, title: '(1) Garden', n: 1, last: 10 }])
    clearHistory(db, 0)
    title('(2) Garden')
    expect(history()).toEqual([])
    expect(visits(db)).toEqual([])
  })
  it('writes nothing from an incognito chat, any of its tabs, or a chat that is gone', () => {
    for (const id of ['ws::secret', 'ws::secret::t17-ab', 'ws::deleted', '', null, 5])
      recordPage(db, { url: G, title: 'x', at: 1, paneId: id, visited: true })
    expect(history()).toEqual([])
    for (const id of ['ws::open', 'ws::open::t17-ab', 'ws']) visit(G, 1, '', id)
    expect(visits(db)).toHaveLength(3)
  })
  it('writes nothing for a chat known as incognito, whatever its row says and also after it is gone', () => {
    noteIncognito('open')
    visit(G, 1)
    endIncognito('open')
    visit(G, 2, '', 'ws::open::t1')
    expect(mayStartWith(db, 'ws', 'ws::open')).toBe(false)
    expect(visits(db)).toEqual([])
    resetIncognito()
    visit(G, 3)
    expect(visits(db)).toHaveLength(1)
  })
  it('writes nothing for an id nobody knows', () => {
    for (const id of ['what-is-this', 'dtab-1', 'gone-project', '__desktop_chat__', 'ws::', '::open::x::']) visit(G, 1, '', id)
    db.exec('DROP TABLE workspaces')
    visit(G, 1, '', 'ws')
    expect(visits(db).length).toBe(0)
  })
  it('a tab of the Computer is written down while it is open and no incognito chat worked in it', () => {
    registerDesktopIpc()
    h.on.get('desktop:report')!({}, { tabs: [{ id: 'dtab-1', url: '', active: true }, { id: 'dtab-2', url: '', active: false }] })
    visit(G, 1, '', 'dtab-1')
    keepTabPrivate(db, 'dtab-2')
    keepTabPrivate(db, 'dtab-2')
    visit(G + 'secret', 2, '', 'dtab-2')
    expect(visits(db).map((v) => v.url)).toEqual([G])
    h.on.get('desktop:gone')!({})
    visit(G, 3, '', 'dtab-1')
    expect(visits(db)).toHaveLength(1)
  })
  it('every tab an incognito chat used stays private until it is closed, however many there are', () => {
    const ids = Array.from({ length: 250 }, (_, i) => `dtab-${i}`)
    registerDesktopIpc()
    h.on.get('desktop:report')!({}, { tabs: ids.map((id) => ({ id, url: '', active: false })) })
    for (const id of ids) keepTabPrivate(db, id)
    for (const id of ids) visit(G, 1, '', id)
    expect(visits(db)).toEqual([])
    forgetTabs(db, ids.slice(1))
    expect(JSON.parse(db.prepare('SELECT value FROM kv').pluck().get() as string)).toEqual(['dtab-0'])
    h.on.get('desktop:gone')!({})
  })
  it('a project never starts with an incognito chat’s page, nor with another project’s', () => {
    const may = (id: unknown): boolean => mayStartWith(db, 'ws', id)
    expect(['ws', 'ws::open', 'ws::open::t1'].map(may)).toEqual([true, true, true])
    expect(['ws::secret', 'ws::deleted', 'other::open', undefined].map(may)).toEqual([false, false, false, false])
  })
  it('never holds a user name or password', () => {
    visit('https://rosa:secret@garden.test/', 1)
    visit('https://garden.test/#access_token=secret&state=1', 2)
    expect(JSON.stringify([history(), visits(db)])).not.toMatch(/rosa|secret/)
    expect(history()).toHaveLength(1)
  })
  it('nor a login that was searched for, now or by an older version', () => {
    const search = 'https://www.google.com/search?q=joe%3Ahunter22%40pond.test'
    const all = (): string => JSON.stringify([history(), visits(db), allBookmarks(db)])
    visit(search, 5, 'joe:hunter22@pond.test - Google Search')
    saveBookmark(db, { url: search, title: 'joe:hunter22@pond.test - Google Search' })
    expect(all()).toContain('google.com/search')
    expect(all()).not.toContain('hunter22')
    db.prepare('INSERT INTO history VALUES (?, ?, 1, 9)').run(search + '&x=1', 'joe:hunter22@pond.test - Google Search')
    ensureBrowserLibrary(db)
    expect(visits(db).map((v) => v.at)).toEqual([9, 5])
    expect(all()).not.toContain('hunter22')
  })
  it('takes over what was kept before, cleaned, once', () => {
    db = new Database(':memory:')
    db.exec(HISTORY)
    db.exec(`INSERT INTO history VALUES ('${G}', 'Garden', 3, 50), ('https://rosa:secret@garden.test/', 'Garden', 2, 70), ('https://a.test/@x', 'A', 1, 60)`)
    ensureBrowserLibrary(db)
    ensureBrowserLibrary(db)
    expect(history()).toEqual([
      { url: 'https://a.test/@x', title: 'A', n: 1, last: 60 },
      { url: G, title: 'Garden', n: 5, last: 70 }
    ])
    expect(visits(db).map((v) => [v.url, v.at])).toEqual([[G, 70], ['https://a.test/@x', 60]])
  })
  it('a first start cut short after the tables leaves nothing for the next one to miss', () => {
    db = new Database(':memory:')
    db.exec(HISTORY)
    db.exec(`INSERT INTO history VALUES ('https://rosa:secret@garden.test/', 'Garden', 2, 70)`)
    // The app is gone before the first page is taken over.
    const cut = new Proxy(db, {
      get: (d, k: 'prepare') => {
        if (k === 'prepare')
          return (sql: string) => {
            if (/FROM history\b/.test(sql)) throw new Error('cut')
            return d.prepare(sql)
          }
        return typeof d[k] === 'function' ? (d[k] as () => unknown).bind(d) : d[k]
      }
    })
    expect(() => ensureBrowserLibrary(cut)).toThrow('cut')
    ensureBrowserLibrary(db)
    expect(history()).toEqual([{ url: G, title: 'Garden', n: 2, last: 70 }])
    expect(visits(db)).toHaveLength(1)
  })
  it('what an older version writes afterwards is cleaned, shown and cleared by time', () => {
    visit(G + 'mine', 10)
    db.exec(`INSERT INTO history VALUES ('https://rosa:secret@garden.test/', 'Garden', 1, 5000), ('${G}#id_token=secret', 'Garden', 1, 5001);
      UPDATE history SET lastVisit = 6000 WHERE url = '${G}mine'`)
    ensureBrowserLibrary(db)
    ensureBrowserLibrary(db)
    expect(history()).toMatchObject([{ url: G, last: 5001 }, { url: G + 'mine', last: 6000 }])
    expect(visits(db).map((v) => [v.url, v.at])).toEqual([[G + 'mine', 6000], [G, 5001], [G + 'mine', 10]])
    db.exec(`INSERT INTO history VALUES ('https://late.test/', '', 1, 7000)`)
    clearHistory(db, 4000)
    expect(history()).toEqual([{ url: G + 'mine', title: '', n: 1, last: 10 }])
  })
  it('clears a time: older visits of the same page stay, a page with none left leaves the suggestions', () => {
    visit(G, 10)
    visit(G, 100)
    visit(G + 'new', 100)
    clearHistory(db, 50)
    expect(history()).toEqual([{ url: G, title: '', n: 1, last: 10 }])
    expect(visits(db)).toHaveLength(1)
  })
  it('removes one page from one day', () => {
    visit(G, 10)
    visit(G, 60)
    visit(G + 'b', 60)
    removeVisits(db, 50, 100, G)
    expect(visits(db).map((v) => [v.url, v.at])).toEqual([[G + 'b', 60], [G, 10]])
  })
  it('pages through a long history without a gap or a double, also within one millisecond', () => {
    for (let i = 0; i < 950; i++) visit(`${G}${i}`, 1000 + Math.floor(i / 300))
    const all: string[] = []
    for (let last; ; ) {
      const got = visits(db, '', last)
      if (!got.length) break
      all.push(...got.map((v) => v.url))
      last = got[got.length - 1]
    }
    expect(all).toHaveLength(950)
    expect(new Set(all).size).toBe(950)
  })
  it('searches names and addresses; % and _ are plain characters', () => {
    visit(G + 'a_b', 1, 'Beds')
    visit(G + 'axb', 2, '100% sun')
    expect(visits(db, 'a_b').map((v) => v.title)).toEqual(['Beds'])
    expect(visits(db, '100%')).toHaveLength(1)
    expect(visits(db, 'BEDS')).toHaveLength(1)
  })
})

describe('bookmarks', () => {
  it('keeps one per address, in a folder, and says when an edit would make two', () => {
    const f = saveFolder(db, ' Plants ')!
    const a = saveBookmark(db, { url: 'https://rosa:secret@garden.test/', title: 'Garden', folderId: f.id })
    expect(a).toMatchObject({ ok: true, bookmark: { url: G, folderId: f.id } })
    const b = saveBookmark(db, { url: G + 'b', title: '', folderId: 'nowhere' })
    expect(b).toMatchObject({ ok: true, bookmark: { title: G + 'b', folderId: null } })
    expect(saveBookmark(db, { id: b.ok && b.bookmark.id, url: G, title: 'x' }).ok).toBe(false)
    expect(saveBookmark(db, { url: 'javascript:alert(1)', title: 'x' }).ok).toBe(false)
    expect(allBookmarks(db).bookmarks).toHaveLength(2)
    expect(searchBookmarks(db, 'gard')).toHaveLength(2)
  })
  it('a removed one stays removed when a late change to it arrives; Undo brings it back', () => {
    const r = saveBookmark(db, { url: G, title: 'Garden' }, 5)
    if (!r.ok) throw new Error()
    removeBookmark(db, r.bookmark.id)
    expect(saveBookmark(db, { ...r.bookmark, folderId: null }).ok).toBe(false)
    expect(allBookmarks(db).bookmarks).toEqual([])
    saveBookmark(db, { ...r.bookmark, restore: true })
    expect(allBookmarks(db).bookmarks).toEqual([r.bookmark])
  })
  it('a removed folder leaves its bookmarks', () => {
    const f = saveFolder(db, 'Plants')!
    expect(saveFolder(db, 'plants')!.id).toBe(f.id)
    saveBookmark(db, { url: G, title: 'Garden', folderId: f.id })
    removeFolder(db, f.id)
    expect(allBookmarks(db)).toMatchObject({ bookmarks: [{ folderId: null }], folders: [] })
  })
})

describe('who may ask', () => {
  const main = { frameTreeNodeId: 1 }
  const wc = { mainFrame: main, isDestroyed: () => false }
  const ours = { sender: wc, senderFrame: main }
  beforeEach(() => {
    h.on.clear()
    h.window = { isDestroyed: () => false, webContents: wc }
    registerBrowserLibraryIpc(() => db)
    visit(G, 10, 'Garden')
    saveBookmark(db, { url: G, title: 'Garden' })
  })
  it('a page, a frame or a view with no window gets nothing and changes nothing', () => {
    const before = JSON.stringify([history(), visits(db), allBookmarks(db)])
    for (const e of [
      { sender: wc, senderFrame: { frameTreeNodeId: 2 } },
      { sender: { ...wc }, senderFrame: main },
      { sender: wc, senderFrame: null }
    ])
      for (const [channel, run] of h.on) {
        const args: unknown[] = channel.includes('record') ? [G + 'x', 't', 5, 'ws::open', true] : channel.includes('save-bookmark') ? [{ url: G + 'x', title: 'x' }, null] : channel.includes('remove-bookmark') ? [allBookmarks(db).bookmarks[0].id] : channel.includes('remove-visit') ? [G, 10] : ['all', undefined]
        expect(JSON.stringify(run(e, ...args) ?? null), channel).not.toMatch(/garden|true/i)
      }
    expect(JSON.stringify([history(), visits(db), allBookmarks(db)])).toBe(before)
  })
  it('an incognito chat saves no bookmark', () => {
    const save = h.on.get('browser-library:save-bookmark')!
    expect(save(ours, { url: G + 'x', title: 'x' }, 'ws::secret')).toMatchObject({ ok: false })
    expect(save(ours, { url: G + 'x', title: 'x' }, 'ws::open')).toMatchObject({ ok: true })
  })
  it('odd words do nothing', () => {
    h.on.get('browser-library:clear')!(ours, 'everything!')
    h.on.get('browser-library:remove-visit')!(ours, G, 'now')
    expect(visits(db)).toHaveLength(1)
  })
})

it('a data copy for an agent goes out without them', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sa-library-'))
  try {
    const file = join(dir, 'cove.db')
    const d = new Database(file)
    d.exec(HISTORY)
    ensureBrowserLibrary(d)
    recordPage(d, { url: 'https://orchid-page.test/', title: 'orchid', at: 1, paneId: 'ws', visited: true })
    saveFolder(d, 'orchid folder')
    saveBookmark(d, { url: 'https://orchid-page.test/', title: 'orchid' })
    d.close()
    await stripCopiedCompanion(file)
    for (const f of readdirSync(dir)) expect(readFileSync(join(dir, f)).includes('orchid'), f).toBe(false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('a data copy holds no scrap of pages cleared before it was taken', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sa-library-'))
  const d = new Database(join(dir, 'cove.db'))
  try {
    d.pragma('journal_mode = WAL')
    d.exec(HISTORY)
    ensureBrowserLibrary(d)
    for (let i = 0; i < 2000; i++)
      recordPage(d, { url: `https://orchid.test/${i}`, title: 'orchid', at: i + 1, paneId: 'ws', visited: true })
    clearHistory(d, 0)
    recordPage(d, { url: 'https://orchid.test/now', title: 'orchid', at: 1, paneId: 'ws', visited: true })
    const c = await copyStores(dir, join(dir, 'copies'))
    d.close()
    expect(readFileSync(join(c.folder, 'cove.db')).includes('orchid')).toBe(false)
  } finally {
    if (d.open) d.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
