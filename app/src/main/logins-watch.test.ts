import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/** sign_in over a real MCP connection, with a made-up login and a stand-in page: when a kept yes counts. */
const PAGE = 'https://acme.test/login'
const h = vi.hoisted(() => ({
  dir: '', filled: 0, handlers: new Map<string, (...a: unknown[]) => unknown>(),
  cards: [] as { requestId: string; why?: string; kind: string }[]
}))
vi.mock('electron', () => ({
  app: { getPath: () => h.dir, isReady: () => true, isPackaged: false, whenReady: () => Promise.resolve(), on: vi.fn() },
  BrowserWindow: { fromWebContents: (s: { win: unknown }) => s.win, getAllWindows: () => [] },
  safeStorage: {},
  ipcMain: { handle: (c: string, fn: (...a: unknown[]) => unknown) => h.handlers.set(c, fn), on: vi.fn() }
}))
vi.mock('./store', () => ({
  getChat: (id: string) => ({ id, title: 't', workspaceId: 'w1' }), getChatIdBySession: () => undefined,
  chatCwd: () => h.dir, getWorkspacePath: () => h.dir, getWorkspaceName: () => 'p', kvGet: () => undefined, kvSet: vi.fn()
}))
vi.mock('./util', () => ({
  broadcastToWindows: (c: string, a: never) => void (c === 'guardrail:ask' && h.cards.push(a)),
  workspaceIdFromPane: (p: string) => p.split('::')[0]
}))
vi.mock('./automation', () => ({
  loginPage: async () => ({ url: async () => PAGE, devtoolsOpen: async () => false, clearCache: async () => undefined }),
  sealPane: vi.fn(), unsealPane: vi.fn(), isSealed: () => false, agentActing: vi.fn(), clearSiteCache: vi.fn()
}))
vi.mock('./browser', () => ({}))
vi.mock('./login-disk', () => ({ findOnDisk: async () => [] }))
vi.mock('./login-fill', () => ({ fillLogin: async () => (h.filled++, { ok: true, url: 'https://acme.test/home' }) }))
vi.mock('./companion/log', () => ({ record: vi.fn() }))

beforeEach(() => {
  h.dir = mkdtempSync(join(tmpdir(), 'logins-watch-'))
  process.env.COVE_USER_DATA = h.dir
})
afterEach(() => {
  delete process.env.COVE_USER_DATA
  rmSync(h.dir, { recursive: true, force: true })
})

it('a kept "Always for this project" does not count in work an Apple Watch message started, and none is given there', async () => {
  const logins = await import('./logins')
  const hooks = await import('./hooks')
  const turn = await import('./watch-turn')
  logins.registerLoginIpc(() => false)
  logins.setAgentPidsProbe(() => [77])
  const sender = { win: { isDestroyed: () => false, webContents: null as unknown }, mainFrame: {} }
  sender.win.webContents = sender
  const ipc = async (c: string, ...a: unknown[]): Promise<unknown> => h.handlers.get(c)!({ sender, senderFrame: sender.mainFrame }, ...a)
  await ipc('logins:save', { name: 'Acme', origins: ['https://acme.test'], username: 'me', password: 'made-up-pass-1', scope: 'global' })

  const server = new McpServer({ name: 't', version: '1' })
  logins.registerLoginTools(server, { basePane: 'w1::c1', pane: () => 'w1::c1', chatId: 'c1', callerPid: async () => 77 })
  const client = new Client({ name: 't', version: '1' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await server.connect(a)
  await client.connect(b)
  const call = async (name: string, args = {}): Promise<string> =>
    ((await client.callTool({ name, arguments: args })) as { content: { text: string }[] }).content[0].text
  /** Sign in; the card it raised, answered with "Always", or none. */
  const signIn = async (yes: boolean | null): Promise<{ why?: string } | null> => {
    const [n, f] = [h.cards.length, h.filled]
    const r = call('sign_in', { login: 'Acme' })
    if (yes === null) {
      expect(await r).toContain('Signed in')
      expect([h.cards.length, h.filled]).toEqual([n, f + 1])
      return null
    }
    await vi.waitFor(() => expect(h.cards.length).toBe(n + 1), 4000)
    const card = h.cards[n]
    hooks.resolveGate(card.requestId, yes, true, 'desktop')
    expect(await r).toContain(yes ? 'Signed in' : 'the person said no')
    expect(h.filled).toBe(f + (yes ? 1 : 0))
    return card
  }

  // Allowed for once in the Watch's work: "Always" pressed all the same keeps nothing.
  turn.noteSend('c1', { watch: true })
  expect((await signIn(true))?.why).toContain('Apple Watch')
  expect(await call('logins_list')).toContain('asks the person first')
  turn.noteSend('c1', { person: true })
  // An ordinary turn: it asks, keeps the Always, and uses it from then on.
  expect((await signIn(true))?.why).toBeUndefined()
  await signIn(null)
  expect(await call('logins_list')).toContain('allowed on the sign-in page')
  turn.noteSend('c1', { watch: true })
  expect((await signIn(false))?.why).toContain('Apple Watch')
  expect((await signIn(true))?.why).toContain('Apple Watch')
  expect(await call('logins_list')).toContain('asks the person first')
  turn.noteSend('c1', { person: true })
  await signIn(null)
  await client.close()
  await server.close()
})
