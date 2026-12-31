import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { generateKeyPairSync } from 'crypto'
import * as fs from 'fs'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { BuildsPage } from '../shared/builds'
import type { AppleConnectResult, AppleKeysHere, AppleP8Result } from '../shared/apple-key'
import type { KeyMeta } from '../shared/keys'

/** Connecting, sharing and disconnecting with a key made here, and a search for it everywhere afterwards. */
const PEM = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
const SECRET = PEM.split('\n')[1]
const ISSUER = '00000000-1111-2222-3333-444444444444'
const h = vi.hoisted(() => ({
  dir: '', kv: new Map<string, string>(), status: 200, said: [] as unknown[], trashed: [] as string[], keepFile: false, picked: '' as string,
  paths: {} as Record<string, string>, handlers: new Map<string, (...a: unknown[]) => unknown>()
}))
const paths = h.paths

vi.mock('electron', () => ({
  app: { getPath: () => h.dir, isReady: () => true, isPackaged: false, whenReady: () => Promise.resolve(), on: vi.fn() },
  BrowserWindow: { fromWebContents: (s: { win: unknown }) => s.win, getAllWindows: () => [] },
  dialog: { showOpenDialog: async () => ({ canceled: !h.picked, filePaths: h.picked ? [h.picked] : [] }) },
  safeStorage: {}, clipboard: { readText: () => '', clear: vi.fn() },
  shell: { trashItem: async (p: string) => { if (h.keepFile) throw new Error('no'); h.trashed.push(p); fs.rmSync(p) } },
  ipcMain: { handle: (c: string, fn: (...a: unknown[]) => unknown) => h.handlers.set(c, fn), on: vi.fn() }
}))
vi.mock('./store', () => ({
  getChat: (id: string) => ({ id, title: 't', workspaceId: 'w1' }), chatCwd: () => h.dir,
  getWorkspacePath: (id: string) => (h.paths[id] ?? (/^w\d$/.test(id) ? join(h.dir, 'nothing') : undefined)), getWorkspaceName: (id: string) => `project ${id}`,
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
  h.kv.clear(); h.said.length = 0; h.trashed.length = 0; h.status = 200; h.picked = ''; h.keepFile = false; logs.length = 0
  for (const m of ['log', 'warn', 'error', 'info'] as const) vi.spyOn(console, m).mockImplementation((...a) => void logs.push(a))
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ data: [] }), { status: h.status }))
  await start()
})
/** A repository with an iPhone app and a build, as far as git alone can tell. */
async function appleRepo(): Promise<string> {
  const d = join(h.dir, 'app')
  mkdirSync(d)
  const { execFileSync } = await import('child_process')
  const git = (...a: string[]): void => void execFileSync('git', ['-C', d, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a])
  git('init', '-q', '-b', 'main')
  git('commit', '-q', '--allow-empty', '-m', 'App 1.0 build 5 for TestFlight')
  return d
}
afterEach(() => {
  delete h.paths.w1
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
    expect(existsSync(join(h.dir, 'own-keys.vault'))).toBe(true)
    await start()
    expect((await import('./keys')).ownKeys()!.ownFor('w1')).toMatchObject({ keyId: 'MADEUP1234', issuerId: ISSUER })
    nowhere()
  })
  it('says so when the file did not go to the Trash, and does not take a link for the file', async () => {
    h.keepFile = true
    expect(await connect({ trash: true })).toMatchObject({ ok: true, note: expect.stringContaining('could not be moved to the Trash') })
    h.keepFile = false
    const real = join(h.dir, 'real')
    mkdirSync(real)
    fs.renameSync(file, join(real, 'k.p8'))
    symlinkSync(join(real, 'k.p8'), file)
    expect(await connect({ trash: true })).toMatchObject({ ok: true, note: expect.stringContaining('real file is still on this Mac') })
    expect([h.trashed, existsSync(file), existsSync(join(real, 'k.p8'))]).toEqual([[], true, true])
    rmSync(real, { recursive: true })
    rmSync(file)
    writeFileSync(file, PEM)
    const t = await ipc<AppleP8Result>('apple:take', file)
    writeFileSync(file, 'something else by now')
    const r = await ipc<AppleConnectResult>('apple:connect', { workspaceId: 'w1', file: t.ok && t.id, keyId: 'MADEUP1234', issuerId: '', trash: true })
    expect(r).toMatchObject({ ok: true, note: expect.stringContaining('could not be moved') })
  })
  it('Connect and Disconnect answer though Apple then says nothing; Cancel ends the try', async () => {
    let calls = 0
    vi.stubGlobal('fetch', async () => (++calls === 1 ? new Response('{"data":[]}') : new Response(new ReadableStream({}))))
    paths.w1 = await appleRepo()
    await (await import('./builds')).lookAtBuilds('w1')
    expect(await connect()).toEqual({ ok: true })
    expect(page('w1').apple).toMatchObject({ asking: true })
    await vi.waitFor(() => expect(calls).toBe(2))
    expect(await ipc('apple:disconnect', 'w1')).toBe(true)
    expect(page('w1').apple).toBeUndefined()
    const t = await ipc<AppleP8Result>('apple:take', file)
    const trying = ipc<AppleConnectResult>('apple:connect', { workspaceId: 'w1', file: t.ok && t.id, keyId: 'MADEUP1234', issuerId: '', trash: false })
    await vi.waitFor(() => expect(calls).toBe(3))
    await ipc('apple:let-go')
    expect(await trying).toMatchObject({ ok: false })
    expect((await import('./keys')).ownKeys()!.ownList()).toEqual([])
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
    const [offer] = (await ipc<AppleKeysHere>('apple:offers', 'w2')).offers
    expect(offer.projects).toEqual(['project w1'])
    expect(await ipc('apple:share', 'w2', offer.id)).toEqual({ ok: true })
    expect(await ipc('apple:offers', 'w2')).toEqual({ offers: [], now: { keyId: 'MADEUP1234', shared: true } })
    await ipc('apple:disconnect', 'w1')
    expect(ownKeys()!.ownFor('w1')).toBeNull()
    expect(ownKeys()!.ownFor('w2')?.keyId).toBe('MADEUP1234')
    // What the form says before the key is replaced.
    expect(await ipc('apple:offers', 'w2')).toEqual({ offers: [], now: { keyId: 'MADEUP1234', shared: false } })
    await ipc('apple:disconnect', 'w2')
    expect(ownKeys()!.ownList()).toEqual([])
    nowhere()
  })
  /** Security review, 2026-12-31: the next save of an app that does not know this key deleted it. */
  it('is still there after an older Superagent wrote its own keys', async () => {
    await connect()
    // What an older one knows: keys.vault, the keys agents may use, and nothing of this one.
    const { KeyVault } = await import('./key-vault')
    const older = new KeyVault(join(h.dir, 'keys.vault'), logins.cipher, Date.now, logins.keyGens())
    older.put('w1', 'Another key', 'made-up')
    await start()
    expect((await import('./keys')).ownKeys()!.ownFor('w1')?.keyId).toBe('MADEUP1234')
    expect((await ipc<KeyMeta[]>('keys:list')).map((k) => k.name).sort()).toEqual(['Another key', 'App Store Connect MADEUP1234'])
    expect(JSON.stringify(Object.keys((older as unknown as { data: object }).data))).not.toContain('own')
    nowhere()
  })
  /** Re-check, 2026-12-31: hidden only once something had opened the file, a look at Builds for one. */
  it('is hidden in agents’ tool answers from the start, though nobody looks at Builds or Settings', async () => {
    await connect()
    await start()
    ;(await import('./keys')).restoreKeyAsks()
    expect(logins.scrubForAgent(`-- ${SECRET} --`)).toBe('-- [hidden by Superagent] --')
    nowhere()
  })
  it.each(['no file', 'damaged', 'an entry that is none', 'not readable'])('an own vault with %s: the start goes on and the agents’ keys stay hidden', async (how) => {
    const { KeyVault } = await import('./key-vault')
    new KeyVault(join(h.dir, 'keys.vault'), logins.cipher, Date.now, logins.keyGens()).put('w1', 'Theirs', 'made-up-agents-key-123')
    const own = join(h.dir, 'own-keys.vault')
    if (how === 'damaged') writeFileSync(own, 'no vault at all')
    if (how === 'an entry that is none') writeFileSync(own, logins.cipher()!.seal(JSON.stringify({ magic: 'superagent-own-keys', keys: [null, { id: 'x' }] })))
    if (how === 'not readable') mkdirSync(own)
    await start()
    const keys = await import('./keys')
    expect(() => keys.restoreKeyAsks()).not.toThrow()
    expect(logins.scrubForAgent('-- made-up-agents-key-123 --')).toBe('-- [hidden by Superagent] --')
    expect(keys.ownKeys()!.ownList()).toEqual([])
    // Connecting works again, and hides the new one.
    expect(await connect()).toEqual({ ok: true })
    expect(logins.scrubForAgent(SECRET)).not.toContain(SECRET)
  })
  it('a save that failed changed nothing', async () => {
    await connect()
    mkdirSync(join(h.dir, 'own-keys.vault.tmp'))
    expect(await ipc('apple:disconnect', 'w1')).toBe(false)
    expect((await import('./keys')).ownKeys()!.ownFor('w1')?.keyId).toBe('MADEUP1234')
    expect(await connect({ workspaceId: 'w2' })).toMatchObject({ ok: false })
    expect((await import('./keys')).ownKeys()!.ownFor('w2')).toBeNull()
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
