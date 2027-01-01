import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * What the store keeps of an incognito chat, on the real store (only the transcripts' worker, a file of the
 * build, is stood in for): nothing in its files once the chat is gone, and an ordinary chat beside it, with
 * the same kinds of rows, exactly as it was.
 */
const h = vi.hoisted(() => {
  // The app's own window: the history takes nothing from anyone else.
  const mainFrame = { frameTreeNodeId: 1 }
  const wc = { mainFrame, isDestroyed: () => false }
  return {
    dir: '',
    asked: [] as string[],
    ipc: new Map<string, (...a: unknown[]) => unknown>(),
    window: { isDestroyed: () => false, webContents: wc },
    event: { sender: wc, senderFrame: mainFrame }
  }
})
vi.mock('electron', () => ({
  app: { getPath: () => h.dir, getVersion: () => '0.0.0', on: () => undefined },
  ipcMain: {
    handle: (n: string, f: (...a: unknown[]) => unknown) => h.ipc.set(n, f),
    on: (n: string, f: (...a: unknown[]) => unknown) => h.ipc.set(n, f)
  },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => h.window }
}))
vi.mock('./util', () => ({ broadcastToWindows: () => undefined }))
vi.mock('./transcripts', async (orig) => ({
  ...(await orig<typeof import('./transcripts')>()),
  initTranscripts: () => undefined,
  transcriptRequest: async (op: string, id?: string) => void h.asked.push(`${op} ${id ?? ''}`),
  readTranscript: () => '[]'
}))
h.dir = mkdtempSync(join(tmpdir(), 'cove-incog-store-'))
const HOME = join(h.dir, 'home')
vi.stubEnv('HOME', HOME)
vi.stubEnv('USERPROFILE', HOME)
vi.stubEnv('TMPDIR', h.dir)

const store = await import('./store')
const { sessionHomes } = await import('./incognito')

/** The words in the store's own files, journal included. */
const inFiles = (word: string): string[] =>
  readdirSync(h.dir).filter((n) => n.startsWith('cove.db') && readFileSync(join(h.dir, n)).includes(word))
const rowsOf = (chat: string): Record<string, unknown> => {
  const db = store.getDb()
  const by = (t: string): unknown[] => db.prepare(`SELECT * FROM ${t} WHERE chatId = ? ORDER BY rowid`).all(chat)
  return {
    chat: db.prepare('SELECT * FROM chats WHERE id = ?').get(chat),
    events: by('chat_events'),
    drafts: by('drafts'),
    queued: by('queued_sends'),
    kv: db.prepare('SELECT key, value FROM kv WHERE instr(key, ?) > 0 ORDER BY key').all(chat)
  }
}
const send = (name: string, ...a: unknown[]): unknown => h.ipc.get(name)!(h.event, ...a)

/** Everything a chat leaves in the store, with `word` in each. */
function use(chat: string, word: string): void {
  const db = store.getDb()
  store.setChatTitle(chat, `${word} title`)
  store.appendChatEvent(chat, 'user', { kind: 'user', text: `${word} said` })
  db.prepare('INSERT INTO drafts (chatId, text, updatedAt) VALUES (?, ?, 1)').run(chat, `${word} draft`)
  store.addQueuedSend(chat, `${word} waits`)
  store.kvSet(`paneUrl:ws::${chat}`, `http://${word}.localhost/`)
  send('kv:set', `cove.sent.${chat}`, `${word} sent`)
  send('history:record', `http://${word}.localhost/`, `${word} home`, 1, `ws::${chat}`, true)
}

let project = ''
beforeAll(() => {
  store.initStore()
  store.registerStoreIpc()
  project = store.createWorkspace(store.createGroup('Work'), 'demo', h.dir)
})
afterAll(() => {
  store.getDb().close()
  vi.unstubAllEnvs()
  rmSync(h.dir, { recursive: true, force: true })
})
let plain = ''
let secret = ''
beforeEach(() => {
  h.asked.length = 0
  plain = store.createChat(project)
  use(plain, 'plainword')
  secret = store.createChat(project, undefined, true)
})

describe('an incognito chat in the store', () => {
  it('is out of every file once deleted, and the ordinary chat beside it is as it was', () => {
    const before = rowsOf(plain)
    use(secret, 'zorvexquill')
    store.deleteChat(secret)
    expect(inFiles('zorvexquill')).toEqual([])
    expect(rowsOf(plain)).toEqual(before)
    expect(rowsOf(secret)).toEqual({ chat: undefined, events: [], drafts: [], queued: [], kv: [] })
    expect(h.asked).toContain(`forget ${secret}`)
    expect(h.asked.filter((a) => a.includes(plain))).toEqual([])
  })

  it('never writes its settings or its pages, and still answers with the settings while it is open', () => {
    use(secret, 'plimthorpe')
    const db = store.getDb()
    expect(db.prepare('SELECT COUNT(*) FROM kv WHERE instr(key, ?) > 0').pluck().get(secret)).toBe(0)
    expect(db.prepare("SELECT COUNT(*) FROM history WHERE url LIKE '%plimthorpe%'").pluck().get()).toBe(0)
    expect(db.prepare("SELECT COUNT(*) FROM history_visits WHERE url LIKE '%plimthorpe%'").pluck().get()).toBe(0)
    expect(db.prepare("SELECT COUNT(*) FROM history WHERE url LIKE '%plainword%'").pluck().get()).toBe(1)
    expect(store.kvGet(`paneUrl:ws::${secret}`)).toContain('plimthorpe')
    expect([...store.kvByPrefix('paneUrl:').keys()]).toEqual(
      expect.arrayContaining([`paneUrl:ws::${secret}`, `paneUrl:ws::${plain}`])
    )
    store.deleteChat(secret)
    expect(store.kvGet(`paneUrl:ws::${secret}`)).toBeFalsy()
  })

  it('stays out when something writes a moment after the delete', () => {
    store.deleteChat(secret)
    send('kv:set', `browserTabs:ws::${secret}`, 'gravnockity')
    send('history:record', 'http://gravnockity.localhost/', 'x', 1, `ws::${secret}`, true)
    expect(inFiles('gravnockity')).toEqual([])
    expect(store.isIncognitoChat(secret)).toBe(true)
    expect(store.isIncognitoChat(plain)).toBe(false)
  })

  it('leaves no scrap of a long chat in pages it shared with ordinary ones', () => {
    for (let round = 0; round < 6; round++) {
      const long = store.createChat(project, undefined, true)
      for (let i = 0; i < 250; i++) {
        store.appendChatEvent(long, 'user', { kind: 'user', text: 'wimblequar '.repeat(1 + ((i * 7 + round) % 40)) })
        if (i % 3 === 0) store.appendChatEvent(plain, 'user', { kind: 'user', text: 'plain '.repeat(1 + ((i * 5) % 40)) })
      }
      const before = rowsOf(plain)
      store.deleteChat(long)
      expect(inFiles('wimblequar')).toEqual([])
      expect(rowsOf(plain)).toEqual(before)
    }
    expect(store.getDb().pragma('integrity_check', { simple: true })).toBe('ok')
  })

  it('goes the whole way when its project is removed, and a chat of another project stays', () => {
    const dir = join(HOME, '.claude', 'projects', 'q')
    mkdirSync(dir, { recursive: true })
    const log = (id: string): string => join(dir, `${id}.jsonl`)
    const ids = ['dddddddd-4444', 'eeeeeeee-5555', 'ffffffff-6666']
    for (const id of ids) writeFileSync(log(id), 'x')
    const other = store.createWorkspace(store.createGroup('Other'), 'other', h.dir)
    const inOther = store.createChat(other, undefined, true)
    use(inOther, 'vexquillon')
    store.setChatSession(inOther, ids[0])
    store.setChatSession(inOther, ids[1])
    store.setChatSession(plain, ids[2])
    const before = rowsOf(plain)
    store.deleteWorkspace(other)
    expect(ids.map((id) => existsSync(log(id)))).toEqual([false, false, true])
    expect(inFiles('vexquillon')).toEqual([])
    expect(h.asked).toContain(`forget ${inOther}`)
    expect(rowsOf(plain)).toEqual(before)
  })

  it('takes the log of every session it had, not only the last, and no other chat’s', () => {
    const dir = join(HOME, '.claude', 'projects', 'p')
    mkdirSync(dir, { recursive: true })
    const log = (id: string): string => join(dir, `${id}.jsonl`)
    const ids = ['aaaaaaaa-1111', 'bbbbbbbb-2222', 'cccccccc-3333']
    for (const id of ids) writeFileSync(log(id), 'x')
    store.setChatSession(secret, ids[0])
    store.setChatSession(secret, ids[1])
    store.setChatSession(plain, ids[2])
    // Known on disk at once: a crash from here on still finds both.
    expect(store.kvGet('incognito.leftovers')).toContain(ids[0])
    expect(store.kvGet('incognito.leftovers')).not.toContain(ids[2])
    store.purgeIncognitoChats(sessionHomes(h.dir, HOME))
    store.clearIncognitoLeftovers(sessionHomes(h.dir, HOME))
    expect(ids.map((id) => existsSync(log(id)))).toEqual([false, false, true])
    expect(store.getChat(plain)).toBeTruthy()
  })
})
