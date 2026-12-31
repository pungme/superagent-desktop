import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { generateKeyPairSync } from 'crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { BuildsPage } from '../shared/builds'
import type { AppleConnectResult, AppleP8Result } from '../shared/apple-key'
import type { KeyMeta } from '../shared/keys'

/** Connecting, sharing and disconnecting with a key made here, and a search for it everywhere afterwards. */
const PEM = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
const SECRET = PEM.split('\n')[1]
const ISSUER = '00000000-1111-2222-3333-444444444444'
const h = vi.hoisted(() => ({
  dir: '', kv: new Map<string, string>(), status: 200, said: [] as unknown[], trashed: [] as string[], picked: '' as string,
  handlers: new Map<string, (...a: unknown[]) => unknown>()
}))
vi.mock('electron', () => ({
  app: { getPath: () => h.dir, isReady: () => true, isPackaged: false, whenReady: () => Promise.resolve(), on: vi.fn() },
  BrowserWindow: { fromWebContents: (s: { win: unknown }) => s.win, getAllWindows: () => [] },
  dialog: { showOpenDialog: async () => ({ canceled: !h.picked, filePaths: h.picked ? [h.picked] : [] }) },
  safeStorage: {}, clipboard: { readText: () => '', clear: vi.fn() },
  shell: { trashItem: async (p: string) => void h.trashed.push(p) },
  ipcMain: { handle: (c: string, fn: (...a: unknown[]) => unknown) => h.handlers.set(c, fn), on: vi.fn() }
}))
vi.mock('./store', () => ({
  getChat: (id: string) => ({ id, title: 't', workspaceId: 'w1' }), chatCwd: () => h.dir,
  getWorkspacePath: (id: string) => (/^w\d$/.test(id) ? join(h.dir, 'nothing') : undefined), getWorkspaceName: (id: string) => `project ${id}`,
  getChatIdBySession: () => undefined, kvGet: (k: string) => h.kv.get(k), kvSet: (k: string, v: string) => void h.kv.set(k, v)
}))
vi.mock('./dot-projects', () => ({ allProjects: () => [] }))
vi.mock('./util', () => ({ broadcastToWindows: (...a: unknown[]) => h.said.push(a), workspaceIdFromPane: (p: string) => p }))
vi.mock('./automation', () => ({}))
vi.mock('./browser', () => ({}))
vi.mock('./login-fill', () => ({}))
vi.mock('./companion/log', () => ({ record: (...a: unknown[]) => h.said.push(a) }))
vi.mock('./claude-cli', () => ({ userShellPath: () => '/usr/bin:/bin' }))

const win = { isDestroyed: () => false, webContents: null as unknown }
const sender = { win, mainFrame: {} }
win.webContents = sender
const ipc = async <T>(c: string, ...a: unknown[]): Promise<T> => {
  const r = (await h.handlers.get(c)!({ sender, senderFrame: sender.mainFrame }, ...a)) as T
  h.said.push(['window reads', c, r])
  return r
}
let logins: typeof import('./logins')
async function start(): Promise<void> {
  vi.resetModules()
  h.handlers.clear()
  logins = await import('./logins')
  logins.registerLoginIpc(() => false)
  logins.setAgentPidsProbe(() => [77])
  ;(await import('./keys')).registerKeyIpc()
  ;(await import('./builds')).registerBuildsIpc()
  ;(await import('./apple-key')).registerAppleKeyIpc()
}
const page = (id: string): BuildsPage => JSON.parse(h.kv.get(`builds.${id}`) ?? 'null')
let file: string
const connect = async (over: object = {}): Promise<AppleConnectResult> => {
  const t = await ipc<AppleP8Result>('apple:take', file)
  if (!t.ok) throw new Error(t.error)
  return ipc('apple:connect', { workspaceId: 'w1', file: t.id, keyId: t.keyId, issuerId: ISSUER, trash: false, ...over })
}
const logs: unknown[] = []
beforeEach(async () => {
  h.dir = realpathSync(mkdtempSync(join(tmpdir(), 'apple-key-')))
  process.env.COVE_USER_DATA = h.dir
  file = join(h.dir, 'AuthKey_MADEUP1234.p8')
  writeFileSync(file, PEM)
  h.kv.clear(); h.said.length = 0; h.trashed.length = 0; h.status = 200; h.picked = ''; logs.length = 0
  for (const m of ['log', 'warn', 'error', 'info'] as const) vi.spyOn(console, m).mockImplementation((...a) => void logs.push(a))
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ data: [] }), { status: h.status }))
  await start()
})
afterEach(() => {
  vi.unstubAllGlobals(); vi.restoreAllMocks()
  delete process.env.COVE_USER_DATA
  rmSync(h.dir, { recursive: true, force: true })
})
/** Not said to the window, an agent, a notice, a log or the store, and in no file but the one it came in. */
function nowhere(): void {
  expect(JSON.stringify([h.said, logs, [...h.kv]])).not.toContain(SECRET)
  for (const n of readdirSync(h.dir)) {
    const p = join(h.dir, n)
    if (p !== file && statSync(p).isFile()) expect(readFileSync(p).includes(SECRET)).toBe(false)
  }
}

describe('connecting', () => {
  it('reads the file in main, tries the key, keeps it sealed, and it is there after a restart', async () => {
    h.picked = file
    expect(await ipc<AppleP8Result>('apple:choose')).toMatchObject({ ok: true, file: 'AuthKey_MADEUP1234.p8', keyId: 'MADEUP1234' })
    expect(await connect({ trash: true })).toEqual({ ok: true })
    expect(h.trashed).toEqual([file])
    expect(existsSync(join(h.dir, 'keys.vault'))).toBe(true)
    await start()
    expect((await import('./keys')).ownKeys()!.ownFor('w1')).toMatchObject({ keyId: 'MADEUP1234', issuerId: ISSUER })
    nowhere()
  })
  it.each([[401, 'didn’t accept'], [403, 'Developer role'], [500, 'didn’t answer']])('Apple answers %i: nothing is saved, and it says why', async (status, why) => {
    h.status = status
    const r = await connect()
    expect(r.ok ? '' : r.error).toContain(why)
    expect((await import('./keys')).ownKeys()!.ownList()).toEqual([])
    nowhere()
  })
  it('refuses what is no such key, and ids that cannot be', async () => {
    const odd = join(h.dir, 'x.p8')
    writeFileSync(odd, 'hello')
    for (const p of [odd, h.dir, 'relative.p8', join(h.dir, 'gone.p8'), 7]) expect((await ipc<AppleP8Result>('apple:take', p)).ok).toBe(false)
    expect(await connect({ keyId: 'x"},{' })).toMatchObject({ ok: false, field: 'keyId' })
    expect(await connect({ issuerId: 'me' })).toMatchObject({ ok: false, field: 'issuerId' })
    expect(await connect({ file: 'another' })).toMatchObject({ ok: false, field: 'file' })
    expect((await connect({ workspaceId: 'gone' })).ok).toBe(false)
  })
  it('a form that was closed holds nothing any more', async () => {
    const t = await ipc<AppleP8Result>('apple:take', file)
    await ipc('apple:let-go')
    expect(await ipc('apple:connect', { workspaceId: 'w1', file: t.ok && t.id, keyId: 'MADEUP1234', issuerId: '' })).toMatchObject({ ok: false, field: 'file' })
  })
  it('only the app’s own window may', async () => {
    for (const c of [...h.handlers.keys()].filter((x) => x.startsWith('apple:')))
      await expect((async () => h.handlers.get(c)!({ sender, senderFrame: {} }, 'w1', 'x'))()).rejects.toThrow('not allowed')
  })
})

describe('who has it', () => {
  it('no agent can list, name or use it, and it is hidden in what they read', async () => {
    await connect()
    const server = new McpServer({ name: 't', version: '1' })
    const { registerKeyTools } = await import('./keys')
    registerKeyTools(server, { workspaceId: 'w1', chatId: 'c1', callerPid: async () => 77 })
    const client = new Client({ name: 't', version: '1' })
    const [a, b] = InMemoryTransport.createLinkedPair()
    await server.connect(a)
    await client.connect(b)
    const call = async (name: string, args: object): Promise<string> =>
      ((await client.callTool({ name, arguments: args as Record<string, unknown> })) as { content: { text: string }[] }).content[0].text
    expect(await call('keys_list', {})).toContain('No keys kept')
    for (const key of ['App Store Connect MADEUP1234', 'MADEUP1234'])
      expect(await call('run_with_key', { what_for: 'x', keys: [{ key }], commands: [['curl', 'https://example.com']] })).toContain('no key')
    expect(logins.scrubForAgent(`-- ${SECRET} --`)).not.toContain(SECRET)
    await client.close()
    nowhere()
  })
  it('another project can use the same key; the last to let go deletes it', async () => {
    await connect()
    const { ownKeys } = await import('./keys')
    const [offer] = await ipc<{ id: string; projects: string[] }[]>('apple:offers', 'w2')
    expect(offer.projects).toEqual(['project w1'])
    expect(await ipc('apple:share', 'w2', offer.id)).toEqual({ ok: true })
    expect(await ipc('apple:offers', 'w2')).toEqual([])
    await ipc('apple:disconnect', 'w1')
    expect(ownKeys()!.ownFor('w1')).toBeNull()
    expect(ownKeys()!.ownFor('w2')?.keyId).toBe('MADEUP1234')
    await ipc('apple:disconnect', 'w2')
    expect(ownKeys()!.ownList()).toEqual([])
    nowhere()
  })
  it('Settings lists it without the key and can delete it', async () => {
    await connect()
    const [k] = await ipc<KeyMeta[]>('keys:list')
    expect(k).toMatchObject({ name: 'App Store Connect MADEUP1234', own: ['w1'] })
    expect(await ipc('keys:remove', k.id)).toBe(true)
    expect(await ipc('keys:list')).toEqual([])
    expect(page('w1')?.apple).toBeUndefined()
    nowhere()
  })
})
