import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * The words of an open incognito chat are never in the store's files, so nothing of them can be left there:
 * the real store and the real transcripts, with the worker (a file of the build) run in place.
 */
const h = vi.hoisted(() => ({ dir: '', ipc: new Map<string, (...a: unknown[]) => unknown>(), dbs: [] as { open: boolean; close(): void }[] }))
vi.mock('better-sqlite3', async (actual) => {
  const { default: Database } = await actual<typeof import('better-sqlite3')>()
  return { default: new Proxy(Database, {
    construct(target, args) {
      const db = Reflect.construct(target, args) as import('better-sqlite3').Database
      h.dbs.push(db)
      return db
    }
  }) }
})
vi.mock('electron', () => ({
  app: { getPath: () => h.dir, getVersion: () => '0.0.0', on: () => undefined },
  ipcMain: {
    handle: (n: string, f: (...a: unknown[]) => unknown) => h.ipc.set(n, f),
    on: (n: string, f: (...a: unknown[]) => unknown) => h.ipc.set(n, f)
  },
  BrowserWindow: { getAllWindows: () => [] },
  webContents: { fromId: () => undefined },
  dialog: {}
}))
vi.mock('./util', () => ({ broadcastToWindows: () => undefined }))
vi.mock('node:worker_threads', async (orig) => {
  const { EventEmitter } = await import('node:events')
  class Worker extends EventEmitter {
    private store: unknown
    constructor(_f: string, private o: { workerData: { path: string; legacyPath: string } }) {
      super()
    }
    unref(): void {}
    postMessage(m: { seq: number; op: string; id: string; value: unknown }): void {
      void import('./transcript-db').then(({ TranscriptDatabase, runTranscriptOp }) => {
        this.store ??= new TranscriptDatabase(this.o.workerData.path, this.o.workerData.legacyPath)
        try {
          this.emit('message', { seq: m.seq, result: runTranscriptOp(this.store as never, m.op, m.id, m.value) })
        } catch (e) {
          this.emit('message', { seq: m.seq, error: (e as Error).message })
        }
      })
    }
  }
  return { ...(await orig<object>()), Worker }
})
h.dir = mkdtempSync(join(tmpdir(), 'cove-incog-memory-'))
vi.stubEnv('HOME', join(h.dir, 'home'))
vi.stubEnv('USERPROFILE', join(h.dir, 'home'))
vi.stubEnv('TMPDIR', h.dir)
vi.mock('./agent', () => ({ killAllAgents: () => undefined }))
vi.mock('./loops', () => ({ _resetLoopsForTests: () => undefined }))
vi.mock('./external-browser', () => ({ closeExternalBrowsers: () => undefined }))
const store = await import('./store')
const t = await import('./transcripts')
const { sessionHomes } = await import('./incognito')

const FILES = ['cove.db', 'cove.db-wal', 'transcripts.sqlite', 'transcripts.sqlite-wal']
const inFiles = (word: string): string[] =>
  FILES.filter((f) => existsSync(join(h.dir, f)) && readFileSync(join(h.dir, f)).includes(word))
const item = (id: string, text: string): unknown => ({ kind: 'msg', msg: { id, role: 'user', text } })

let project = ''
beforeAll(() => {
  store.initStore()
  store.registerStoreIpc()
  project = store.createWorkspace(store.createGroup('Work'), 'demo', h.dir)
})
afterAll(() => {
  for (const db of h.dbs) if (db.open) db.close()
  vi.unstubAllEnvs()
  rmSync(h.dir, { recursive: true, force: true })
})

/** Everything said in a chat, by every way it is said. */
async function talk(chat: string, word: string, n = 40): Promise<void> {
  store.setChatTitle(chat, `${word} title`)
  for (let i = 0; i < n; i++) {
    store.appendChatEvent(chat, i % 2 ? 'assistant' : 'user', { kind: 'user', text: `${word} said ${i}`, from: 'desktop', id: `e${i}` })
    await store.appendChatItems(chat, [item(`m${i}`, `${word} wrote ${i} ${`${word} `.repeat(i * 3)}`)])
  }
  store.setChatDraft(chat, `${word} draft`)
  store.addQueuedSend(chat, `${word} waits`)
}

describe('an open incognito chat', () => {
  it('is in no file, not for a moment, and answers every question as an ordinary one does', async () => {
    const plain = store.createChat(project)
    const secret = store.createChat(project, undefined, true)
    await talk(plain, 'plainword')
    await talk(secret, 'zorvexquill')
    expect(inFiles('zorvexquill')).toEqual([])
    expect(inFiles('plainword').length).toBeGreaterThan(1)

    const swap = (v: unknown): unknown =>
      JSON.parse(JSON.stringify(v).replaceAll('zorvexquill', 'plainword').replaceAll(secret, plain).replace(/"(ts|createdAt)":\d+/g, '"$1":0'))
    const ask = async (c: string): Promise<Record<string, unknown>> => ({
      title: store.getChat(c)?.title,
      inList: store.listAllChats().find((x) => x.id === c)?.title,
      events: store.listChatEvents(c, 0),
      tail: store.tailChatEvents(c, 5),
      texts: store.tailChatTexts(c, 5),
      before: [...store.chatEventsBefore(c, 6)],
      count: store.chatEventCount(c),
      last: store.lastChatEventSeq(c),
      words: store.countWords(c, 3, 30),
      first: store.firstUserText(c),
      preview: store.lastChatPreview(c),
      said: store.agentSaidInChat(c, `${c === plain ? 'plainword' : 'zorvexquill'} said 3`),
      draft: store.chatDraft(c),
      waits: store.countQueuedSends(c),
      items: store.loadChatItems(c),
      small: t.readTranscriptTail(c, 3),
      whole: await t.loadTranscript(c),
      part: await t.loadTranscriptTail(c, 30)
    })
    const [a, b] = [await ask(plain), await ask(secret)]
    expect(b.count).toBe(40)
    expect(swap(b)).toEqual(swap(a))
    const rows = h.ipc.get('chat:listAll')!({}) as { id: string; title: string }[]
    expect(rows.find((r) => r.id === secret)?.title).toBe('zorvexquill title')
    const id = store.listQueuedSends(secret)[0].id
    expect(store.cancelQueuedSend(secret, id)).toBe(true)
    expect(store.countQueuedSends(secret)).toBe(0)
  })

  it('saves a patch like the window does, and is emptied by a clear', async () => {
    const secret = store.createChat(project, undefined, true)
    const { revision } = await t.loadTranscript(secret)
    const ack = await t.saveTranscriptPatch(secret, { revision, operation: 'op', length: 1, changes: [[0, JSON.stringify(item('a', 'gravnockity'))]] })
    expect(ack.revision).toBe(revision + 1)
    expect(store.loadChatItems(secret)).toHaveLength(1)
    store.appendChatEvent(secret, 'user', { kind: 'user', text: 'gravnockity' })
    store.clearChat(secret)
    expect(store.loadChatItems(secret)).toEqual([])
    expect(store.chatEventCount(secret)).toBe(0)
    expect(inFiles('gravnockity')).toEqual([])
  })

  it('is gone with a delete and with a quit, also for what is written a moment later', async () => {
    const plain = store.createChat(project)
    await talk(plain, 'ordinary', 5)
    const kept = [store.listChatEvents(plain, 0), store.loadChatItems(plain), store.chatDraft(plain)]
    for (const end of [(c: string) => store.deleteChat(c), () => store.endIncognitoChats(sessionHomes(h.dir, join(h.dir, 'home')))]) {
      const secret = store.createChat(project, undefined, true)
      await talk(secret, 'plimthorpe', 10)
      await end(secret)
      expect(store.getChat(secret)).toBeUndefined()
      expect(store.listChatEvents(secret, 0)).toEqual([])
      expect(store.loadChatItems(secret)).toEqual([])
      expect(store.chatDraft(secret)).toBe('')
      expect(() => store.appendChatEvent(secret, 'user', { text: 'plimthorpe' })).toThrow()
      expect(store.setChatDraft(secret, 'plimthorpe')).toBe(false)
      await store.appendChatItems(secret, [item('late', 'plimthorpe')]).catch(() => undefined)
      expect(store.loadChatItems(secret)).toEqual([])
    }
    expect(inFiles('plimthorpe')).toEqual([])
    expect([store.listChatEvents(plain, 0), store.loadChatItems(plain), store.chatDraft(plain)]).toEqual(kept)
    expect(readdirSync(h.dir).filter((f) => /plimthorpe/.test(f))).toEqual([])
  })

  it('has only its neutral name in the file', () => {
    const secret = store.createChat(project, undefined, true)
    store.setChatTitle(secret, 'wimblequar')
    expect((h.ipc.get('chat:update')!({}, secret, { title: 'wimblequar two' }))).toBeTruthy()
    expect(store.getChat(secret)?.title).toBe('wimblequar two')
    expect(store.getDb().prepare('SELECT title FROM chats WHERE id = ?').pluck().get(secret)).toBe('Incognito chat')
    expect(inFiles('wimblequar')).toEqual([])
  })

  // Last: it empties the store.
  it('goes with "Reset Superagent" too, its agent’s logs included', async () => {
    const logs = join(h.dir, 'home', '.claude', 'projects', 'p')
    mkdirSync(logs, { recursive: true })
    const [first, second, other] = ['aaaaaaaa-1111', 'bbbbbbbb-2222', 'cccccccc-3333'].map((id) => join(logs, `${id}.jsonl`))
    for (const f of [first, second, other]) writeFileSync(f, 'x')
    const secret = store.createChat(project, undefined, true)
    store.setChatSession(secret, 'aaaaaaaa-1111')
    store.setChatSession(secret, 'bbbbbbbb-2222')
    await talk(secret, 'vexquillon', 3)
    const { wipeAppData } = await import('./reset')
    await wipeAppData(h.dir)
    expect([first, second, other].map((f) => existsSync(f))).toEqual([false, false, true])
    expect(store.listChatEvents(secret, 0)).toEqual([])
    expect(store.loadChatItems(secret)).toEqual([])

    // An agent that was still ending writes one more line; a chat after the reset has its own log.
    writeFileSync(first, 'late')
    store.clearIncognitoLeftovers(sessionHomes(h.dir))
    expect([first, second, other].map((f) => existsSync(f)), 'the next start').toEqual([false, false, true])
    expect(store.kvGet('incognito.leftovers')).toBeUndefined()
  })
})
