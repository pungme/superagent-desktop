import Database from 'better-sqlite3'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GAP, type InboxState } from '../../shared/inbox'

/**
 * Inbox deleted while it is busy (fourth security review, 31 December 2026), through the app's own deleteUserApp, its own
 * approval cards and its own file. Made up: Mail, the reader, the Trash (a folder) and the store.
 */
type Ask = (system: string, prompt: string, signal: AbortSignal) => Promise<{ ok: true; text: string } | { ok: false; why: string; text: string }>
const h = vi.hoisted(() => ({
  root: '', db: null as unknown as import('better-sqlite3').Database, calls: new Map<string, (e: unknown, ...a: unknown[]) => unknown>(),
  cards: [] as { requestId: string }[], sent: [] as unknown[], trash: null as null | (() => Promise<void>), mail: null as null | (() => Promise<void>), ask: null as unknown as Ask, cipher: true
}))
vi.mock('electron', () => ({
  app: { isReady: () => true, getPath: () => h.root, on: () => undefined },
  ipcMain: { handle: (n: string, f: never) => void h.calls.set(n, f), on: () => undefined },
  shell: { trashItem: async (p: string) => (await h.trash?.(), renameSync(p, join(h.root, 'trash', p.split('/').at(-1)!))) },
  // Classes: deleting also tells Meetings, whose imports look at the windows' own methods.
  BrowserWindow: class { static getAllWindows = () => [] }, BaseWindow: class {}, Notification: class {}, dialog: {}, net: { isOnline: () => true }
}))
vi.mock('../user-app-view', () => ({ hasAside: () => false, appUnsaved: () => false, onAppUnsaved: () => undefined, onAppSaved: () => undefined, setUserAppsRoot: () => undefined, flushAllAppData: () => undefined, reloadApp: () => undefined, forgetApp: () => undefined }))
vi.mock('../user-app-own', () => ({ dropOwnTime: () => undefined, ownTime: () => null, setAppJob: () => undefined, setInboxJob: () => undefined }))
vi.mock('../util', () => ({ broadcastToWindows: (_c: string, p: { requestId?: string; preview?: string }) => void (p?.requestId && p.preview && h.cards.push(p as never)) }))
vi.mock('../accounts', () => ({ setStaysOnAgent: () => undefined }))
vi.mock('../agent', () => ({ findSessionByChat: () => undefined, stopAgent: () => undefined }))
vi.mock('../agent-log', () => ({ agentLog: () => undefined }))
vi.mock('../companion/log', () => ({ isGenerating: () => false, logBus: { on: () => undefined } }))
vi.mock('../companion/rpc', () => ({ askFromDot: async () => ({ ok: true }) }))
vi.mock('../dot-projects', () => ({ allProjects: () => [{ path: '/made-up', name: 'Lamps' }] }))
vi.mock('../environment', () => ({ detectEnvironment: async () => ({ claude: { installed: true, loggedIn: true } }) }))
vi.mock('../logins', () => ({ appGens: () => ({ get: () => null, set: () => undefined, read: () => null, write: () => undefined }), cipher: () => (h.cipher ? { seal: (t: string) => Buffer.from(t), open: (b: Buffer) => b.toString() } : null) }))
vi.mock('./agent', () => ({ askBare: (_a: string, s: string, p: string, signal: AbortSignal) => h.ask(s, p, signal) }))
vi.mock('./lookup', () => ({ passagesFor: async () => [{ project: 'Lamps', file: 'a.md', text: 'six days' }] }))
vi.mock('../mail', () => ({
  mailConnected: () => true, mailStatus: () => ({ supported: true, connected: true }), callMail: async (op: string, m: unknown) => void h.sent.push([op, m]),
  mailForInbox: async (q: { op: string; ids?: number[] }) => {
    if (q.op === 'inbox.addresses') return await h.mail?.(), { addresses: ['kim@home.example'] }
    const box = [1, 2].map((id) => ({ id, sender: `Anna ${id} <a${id}@x.example>`, subject: `S${id}`, at: Date.now() - 1000 * id, answered: false, replyTo: '', headers: '', me: ['kim@home.example'], to: [], body: 'which day?' }))
    return q.op === 'inbox.list' ? { total: 2, mails: box } : q.op === 'inbox.mails' ? { mails: box.filter((m) => q.ids!.includes(m.id)) } : { heard: [], sent: [] }
  }
}))
vi.mock('../store', () => ({
  getDb: () => h.db, activeSpaceId: () => 'home', revealSpaceOfApp: () => false, ensureDesktopWorkspace: () => ({ workspaceId: 'desk' }),
  createChat: () => (h.db.prepare("INSERT INTO chats (id) VALUES ('chat-1')").run(), 'chat-1'),
  getChat: (id: string) => h.db.prepare('SELECT * FROM chats WHERE id = ?').get(id), getChatIdBySession: () => undefined,
  setChatTitle: () => undefined, setChatProvider: () => undefined, setChatCwd: () => undefined, archiveChats: () => undefined, kvSet: () => undefined, kvGet: () => null, kvDel: () => undefined, DESKTOP_WORKSPACE_ID: 'desk'
}))
import { resolveGate, setPhonePairedProbe } from '../hooks'
import '../tool-call'
import { addCatalogApp } from '../user-app-catalog'
import { deleteUserApp } from '../user-apps'
import { ensureUserApps } from '../user-apps-store'
import { inboxState, registerInbox } from './index'

const wait = (ms = 20): Promise<void> => new Promise((r) => setTimeout(r, ms))
const form = (o: object = {}): string => JSON.stringify({ kind: 'answer', wants: 'Asks', proof: '', by: null, owed: false, asks_secret: false, draft: 'Hello', fact: null, ...o })
const says = (text: string): Ask => async () => ({ ok: true, text })
/** Ends when it is stopped, like the real reader, or when the test lets it. */
const held = (): { ask: Ask; signal: () => AbortSignal; answer: (text: string) => void } => {
  let s!: AbortSignal
  const go: ((text: string) => void)[] = []
  return {
    ask: (_s, _p, signal) =>
      new Promise((r) => {
        s = signal
        go.push((text) => r({ ok: true, text }))
        signal.addEventListener('abort', () => r({ ok: false, why: 'stopped', text: 'You stopped it.' }))
      }),
    signal: () => s, answer: (t) => go.forEach((f) => f(t))
  }
}
let id = ''
/** Whether a late Allow was taken. */
let allowed: boolean | undefined
const call = (what: string, ...a: unknown[]): Promise<{ ok: boolean; why?: string }> => Promise.resolve(h.calls.get(`inbox:${what}`)!({}, id, ...a)) as never
const state = async (): Promise<InboxState> => (await inboxState(id))!
const folder = (): string => join(h.root, 'apps', id)
const read = async (): Promise<void> => {
  await call('read')
  await vi.waitFor(async () => expect((await state()).run).toBeUndefined())
}
beforeEach(async () => {
  Object.assign(h, { root: mkdtempSync(join(tmpdir(), 'inbox-delete-')), db: new Database(':memory:'), cards: [], sent: [], trash: null, mail: null, ask: says(form()), cipher: true })
  mkdirSync(join(h.root, 'trash'))
  h.db.exec('CREATE TABLE chats (id TEXT PRIMARY KEY, title TEXT, archivedAt INTEGER, provider TEXT); CREATE TABLE spaces (id TEXT PRIMARY KEY)')
  ensureUserApps(h.db)
  setPhonePairedProbe(() => false)
  registerInbox()
  id = addCatalogApp('inbox')!.id
})
afterEach(() => {
  h.db.close()
  rmSync(h.root, { recursive: true, force: true })
})

/** Each brings Inbox into one busy state and says how what it waits for ends later, after the deletion. */
const BUSY: Record<string, () => Promise<{ late: () => void; signal?: () => AbortSignal }>> = {
  'the reader reads': async () => {
    const x = held()
    h.ask = x.ask
    await call('read')
    await vi.waitFor(() => expect(x.signal()).toBeTruthy())
    return { late: () => x.answer(form()), signal: x.signal }
  },
  'Mail is still fetching': async () => {
    await read()
    let go!: () => void
    h.mail = () => new Promise((r) => (go = r))
    await call('read')
    await vi.waitFor(() => expect(go).toBeTruthy())
    return { late: () => go() }
  },
  'a draft is rewritten': async () => {
    await read()
    const x = held()
    h.ask = x.ask
    void call('rewrite', 'm1', 'shorter', 'Hello')
    await vi.waitFor(() => expect(x.signal()).toBeTruthy())
    return { late: () => x.answer('{"draft": "Hey"}'), signal: x.signal }
  },
  'a look-up runs': async () => {
    h.ask = says(form({ draft: `It takes ${GAP}.`, fact: { question: 'How long?', words: ['days'] } }))
    await read()
    await call('projects', ['/made-up'])
    const x = held()
    h.ask = x.ask
    void call('look', 'm1')
    await vi.waitFor(() => expect(x.signal()).toBeTruthy())
    return { late: () => x.answer('{"passage": 1, "quote": "six days", "text": "six days"}'), signal: x.signal }
  },
  'a send question is open': async () => {
    await read()
    void call('send', 'm1', 'Hello')
    await vi.waitFor(() => expect(h.cards).toHaveLength(1))
    return { late: () => void (allowed = resolveGate(h.cards[0].requestId, true, false, 'desktop')) }
  }
}

describe.each(Object.entries(BUSY))('deleted while %s', (name, busy) => {
  it.each([false, true])('nothing comes back on the disk, and nothing is sent (a phone paired: %s)', async (phone) => {
    setPhonePairedProbe(() => phone)
    const { late, signal } = await busy()
    expect(await deleteUserApp(id)).toEqual({ ok: true })
    late()
    await wait()
    expect(readdirSync(join(h.root, 'apps'))).toEqual([])
    expect(readdirSync(join(h.root, 'trash'))).toHaveLength(1)
    expect(h.sent).toEqual([])
    if (signal) expect(signal().aborted).toBe(true)
    if (name.includes('send')) expect(allowed).toBe(false)
    expect(await call('keep', 'm1', 'x')).toMatchObject({ ok: false })
  })
  it('the move to the Trash fails: the folder is back, and Inbox works with its cards', async () => {
    const { late } = await busy()
    // What it waited for ends, and its window asks again, while the folder is on its way.
    h.trash = async () => {
      late()
      await inboxState(id)
      await wait()
      expect(existsSync(folder())).toBe(false)
      throw new Error('no Trash')
    }
    const before = (await state()).cards.map((c) => c.id)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(await deleteUserApp(id)).toMatchObject({ ok: false })
    expect(readdirSync(join(h.root, 'apps'))).toEqual([id])
    expect(existsSync(join(folder(), 'files'))).toBe(true)
    await wait()
    expect((await state()).cards.map((c) => c.id)).toEqual(before)
    expect(h.sent).toEqual([])
    // All of it works again: reading, a rewrite, and a send after the person's yes.
    Object.assign(h, { mail: null, ask: says(form()) })
    await read()
    expect((await state()).cards).toHaveLength(2)
    h.ask = says('{"draft": "Hey there"}')
    expect(await call('rewrite', 'm2', 'shorter', 'Hello')).toEqual({ ok: true })
    const n = h.cards.length
    const going = call('send', 'm2', 'Hey there')
    await vi.waitFor(() => expect(h.cards).toHaveLength(n + 1))
    expect(resolveGate(h.cards.at(-1)!.requestId, true, false, 'desktop')).toBe(true)
    expect(await going).toEqual({ ok: true })
    expect(h.sent).toHaveLength(1)
    expect(readFileSync(join(folder(), 'inbox', 'cards.sealed'), 'utf8')).toContain('Hey there')
  })
})

describe('deleted while nothing goes on', () => {
  it('stays: it is gone, and its folder is in the Trash with the cards', async () => {
    await read()
    expect(await deleteUserApp(id)).toEqual({ ok: true })
    expect(await inboxState(id)).toBeNull()
    const [named] = readdirSync(join(h.root, 'trash'))
    expect(existsSync(join(h.root, 'trash', named, 'inbox', 'cards.sealed'))).toBe(true)
  })
  it('no key to save with, and the move fails: the cards that are only in memory are still there', async () => {
    h.cipher = false
    await read()
    h.trash = async () => Promise.reject(new Error('no Trash'))
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(await deleteUserApp(id)).toMatchObject({ ok: false })
    expect((await state()).cards).toHaveLength(2)
  })
})
