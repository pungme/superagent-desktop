import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, expect, it, vi } from 'vitest'

/** A saved login used in an incognito chat: never a standing yes, also when the window answers "Always". Made-up login. */
const h = vi.hoisted(() => ({ dir: '', said: [] as unknown[][], ipc: new Map<string, (...a: unknown[]) => unknown>() }))
vi.mock('electron', () => ({
  app: { getPath: () => h.dir, isReady: () => true, isPackaged: false, whenReady: () => Promise.resolve(), on: vi.fn() },
  BrowserWindow: { fromWebContents: (s: { win: unknown }) => s.win, getAllWindows: () => [] },
  safeStorage: {},
  ipcMain: { handle: (c: string, fn: (...a: unknown[]) => unknown) => h.ipc.set(c, fn), on: vi.fn() }
}))
vi.mock('./store', () => ({
  getChat: (id: string) => ({ id, title: 'x', workspaceId: 'w1' }),
  getChatIdBySession: () => undefined, getWorkspaceName: () => 'shop', kvGet: () => undefined, kvSet: vi.fn()
}))
vi.mock('./util', () => ({ broadcastToWindows: (...a: unknown[]) => h.said.push(a), workspaceIdFromPane: (p: string) => p.split('::')[0] }))
vi.mock('./automation', () => ({
  loginPage: async () => ({ url: async () => 'https://shop.example/login', devtoolsOpen: async () => false, clearCache: async () => undefined }),
  sealPane: vi.fn(), unsealPane: vi.fn(), isSealed: () => false, agentActing: () => false, clearSiteCache: vi.fn()
}))
vi.mock('./browser', () => ({ paneIdOfWebContents: (c: { pane: string }) => c.pane }))
vi.mock('./login-hand', () => ({ siteOfFrame: () => ({ ok: true, origin: 'https://garden.example' }) }))
vi.mock('./login-disk', () => ({ findOnDisk: async () => [] }))
vi.mock('./login-fill', () => ({ fillLogin: async () => ({ ok: true }) }))
vi.mock('./companion/log', () => ({ record: vi.fn() }))

h.dir = mkdtempSync(join(tmpdir(), 'incog-login-'))
vi.stubEnv('COVE_USER_DATA', h.dir)
afterAll(() => rmSync(h.dir, { recursive: true, force: true }))

const logins = await import('./logins')
const hooks = await import('./hooks')
const { noteIncognito } = await import('./incognito-ids')

const frame = {}
const sender: { win?: unknown; mainFrame: unknown } = { mainFrame: frame }
sender.win = { isDestroyed: () => false, webContents: sender }
const ipc = (c: string, ...a: unknown[]): unknown => h.ipc.get(c)!({ sender, senderFrame: frame }, ...a)
type Asked = { requestId: string; noAlways?: string }
const asked = (): Asked[] => h.said.filter((x) => x[0] === 'guardrail:ask').map((x) => x[1] as Asked)

async function signIn(chatId: string): Promise<Asked | null> {
  const tools = new Map<string, (a: object, extra: object) => Promise<{ content: { text: string }[] }>>()
  logins.registerLoginTools({ registerTool: (n: string, _s: unknown, fn: never) => tools.set(n, fn) } as never, {
    basePane: `w1::${chatId}`, pane: () => `w1::${chatId}`, chatId, callerPid: async () => 77
  })
  const before = asked().length
  const r = tools.get('sign_in')!({ login: 'Shop' }, { signal: new AbortController().signal })
  const first = await Promise.race([r.then(() => null), vi.waitFor(() => { expect(asked().length).toBe(before + 1); return asked().at(-1)! })])
  if (first) hooks.resolveGate(first.requestId, true, true, 'desktop')
  expect((await r).content[0].text).not.toMatch(/^Not signed in/)
  return first
}
const allowedIn = (): string[] => (ipc('logins:list') as { logins: { allowedIn: string[] }[] }).logins[0].allowedIn

it('asks each time and says why; an ordinary chat’s Always is kept as before, and counts here too', async () => {
  logins.registerLoginIpc(() => false)
  logins.setAgentPidsProbe(() => [77])
  expect(ipc('logins:save', { name: 'Shop', origins: ['https://shop.example'], username: 'me@example.com', password: 'made-up-pass', scope: 'global' })).toMatchObject({ ok: true })
  noteIncognito('secret')
  expect((await signIn('secret'))?.noAlways).toContain('incognito')
  expect(allowedIn()).toEqual([])
  expect(await signIn('secret')).not.toBeNull()

  const plain = await signIn('plain')
  expect(plain?.noAlways).toBeUndefined()
  expect(allowedIn()).toEqual(['w1'])
  expect(await signIn('secret')).toBeNull()
})

it('a sign-in by hand there is not offered for saving, new or changed; in an ordinary chat it is', () => {
  const offers = (): unknown[] => h.said.filter((x) => x[0] === 'logins:offer').map((x) => (x[1] as { username: string }).username)
  const typed = (chatId: string, username: string): void =>
    logins.captureLogin({ sender: { pane: `w1::${chatId}` }, senderFrame: {} } as never, { username, password: 'typed-made-up' })
  noteIncognito('secret')
  typed('secret', 'quiet@example.com')
  typed('secret::tab-2', 'quiet@example.com')
  expect(offers()).toEqual([])
  typed('plain', 'open@example.com')
  expect(offers()).toEqual(['open@example.com'])
})

it('nobody answers: the agent hears of the phone in an ordinary chat, never in an incognito one', async () => {
  expect(ipc('logins:save', { name: 'Late', origins: ['https://shop.example'], username: 'late@example.com', password: 'made-up-late', scope: 'global' })).toMatchObject({ ok: true })
  noteIncognito('secret')
  const late = async (chatId: string): Promise<string> => {
    const tools = new Map<string, (a: object, extra: object) => Promise<{ content: { text: string }[] }>>()
    logins.registerLoginTools({ registerTool: (n: string, _s: unknown, fn: never) => tools.set(n, fn) } as never, {
      basePane: `w1::${chatId}`, pane: () => `w1::${chatId}`, chatId, callerPid: async () => 77
    })
    vi.useFakeTimers()
    try {
      const r = tools.get('sign_in')!({ login: 'Late' }, { signal: new AbortController().signal })
      await vi.advanceTimersByTimeAsync(hooks.TOOL_WAIT_MS + 1_000)
      return (await r).content[0].text
    } finally {
      vi.useRealTimers()
    }
  }
  expect(await late('secret')).toMatch(/nobody has answered\. The question stays open on the Mac\./)
  expect(await late('plain')).toContain("on the Mac and on the person's phone")
})
