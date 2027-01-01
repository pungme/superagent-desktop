import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NO_KEYCHAIN, NO_REOPEN } from './stand-in'

/**
 * What the AGENT of an incognito chat drives, by its real tools: the chat's own signed-out pane, never the
 * Computer's browser (Chats is the Computer's workspace) nor a pane shared with ordinary chats; and the page it
 * has open never becomes the project's address. Local pages, made-up data, no agent runs.
 */
const HOME_WS = '__desktop_chat__'
let app: ElectronApplication
let page: Page
let site: Server
let base = ''
let mcp = ''
let tmp = ''

test.beforeEach(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'cove-incog-agent-'))
  site = createServer((q, r) => {
    const who = /who=([^;]+)/.exec(q.headers.cookie ?? '')?.[1]
    if (q.url === '/login') return r.writeHead(302, { location: '/ordinary', 'set-cookie': 'who=ann; Path=/; Max-Age=9999' }).end()
    r.writeHead(200, { 'content-type': 'text/html' })
    r.end(`<!doctype html><title>shop ${q.url}</title><p>${who ? `signed in as ${who}` : 'signed out'}</p>`)
  })
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()))
  base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`
  for (const d of ['data', 'proj', 'home/.claude']) mkdirSync(join(tmp, d), { recursive: true })
  writeFileSync(join(tmp, 'claude'), '#!/bin/sh\n[ "$1" = --version ] && echo "2.1.314 (Claude Code)"\nexit 0\n')
  chmodSync(join(tmp, 'claude'), 0o755)
  app = await electron.launch({
    args: [...NO_KEYCHAIN, join(process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out'), 'main', 'index.js'), ...NO_REOPEN],
    env: {
      ...process.env,
      HOME: join(tmp, 'home'),
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: join(tmp, 'data'),
      COVE_E2E_PROJECT: join(tmp, 'proj'),
      COVE_E2E_MCP_URL_FILE: join(tmp, 'mcp-url.txt'),
      COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'),
      COVE_E2E_AGY_BIN: '/usr/bin/false',
      COVE_E2E_CODEX_BIN: '/usr/bin/false',
      NODE_ENV: 'production'
    }
  })
  page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate(() => {
    localStorage.setItem('cove.onboarded', '1')
    localStorage.setItem('cove.connectionsOffered', '1')
  })
  await page.reload()
  await page.waitForSelector('.sidebar', { timeout: 20_000 })
  await expect.poll(() => existsSync(join(tmp, 'mcp-url.txt'))).toBe(true)
  mcp = readFileSync(join(tmp, 'mcp-url.txt'), 'utf8')
})
test.afterEach(async () => {
  await app?.close().catch(() => {})
  site.close()
  rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

/** As the chat's agent asks, with the token the app gave that chat. */
async function rpc(ws: string, chat: string, method: string, params: object): Promise<string> {
  const k = await app.evaluate((_e, [w, c]) => (globalThis as unknown as { __mcpToken: (w: string, c: string) => string }).__mcpToken(w, c), [ws, chat])
  const res = await fetch(`${mcp}?ws=${encodeURIComponent(ws)}&chat=${chat}&k=${k}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
  })
  return await res.text()
}
const tool = (ws: string, chat: string, name: string, args: object = {}): Promise<string> => rpc(ws, chat, 'tools/call', { name, arguments: args })

/** Every web page open now: its path, and whether its profile is in memory only. */
const open = (): Promise<{ path: string; memory: boolean }[]> =>
  app.evaluate(
    ({ webContents }, b) =>
      webContents.getAllWebContents().filter((w) => w.getURL().startsWith(b)).map((w) => ({ path: w.getURL().slice(b.length), memory: !w.session.storagePath })),
    base
  )
const history = (): Promise<string> => page.evaluate(async (b) => JSON.stringify(await window.cove.historySearch(b)), base)

async function chatOnScreen(incognito: boolean): Promise<string> {
  const had = (await page.evaluate((w) => window.cove.chatList(w), HOME_WS)).map((c) => c.id)
  await page.evaluate((i) => window.dispatchEvent(new CustomEvent('cove:new-chat', { detail: { incognito: i } })), incognito)
  let id = ''
  await expect.poll(async () => (id = (await page.evaluate((w) => window.cove.chatList(w), HOME_WS)).map((c) => c.id).find((c) => !had.includes(c)) ?? '')).not.toBe('')
  await expect(page.locator('[data-testid="incognito-notice"]:visible')).toHaveCount(incognito ? 1 : 0)
  return id
}

/** Its agent opens a page and it stays: a pane that is just being made loads its own "New tab" page, which can win over the first ask. */
async function opened(ws: string, chat: string, path: string, memory: boolean): Promise<void> {
  await expect(async () => {
    expect(await tool(ws, chat, 'browser_navigate', { url: `${base}/${path}` })).toContain(path)
    await page.waitForTimeout(700)
    expect(await open()).toContainEqual({ path: `/${path}`, memory })
  }).toPass({ timeout: 30_000 })
}

/** The Computer's browser with one tab, as its window makes it: ordinary, and signed in. */
async function computerTab(): Promise<void> {
  await page.evaluate(
    async ([id, u]) => {
      await window.cove.browserCreate(id, 'persist:browser')
      await window.cove.browserNavigate(id, u)
      window.cove.desktopReport({ open: true, bounds: { w: 900, h: 600 }, tabs: [{ id, url: u, active: true }] })
    },
    ['dtab-1-test', `${base}/login`]
  )
  await expect.poll(open).toEqual([{ path: '/ordinary', memory: false }])
}

for (const computer of [true, false])
  test(`in Chats, ${computer ? 'with the Computer’s browser open' : 'before the Computer was ever opened'}: its agent gets its own signed-out pane`, async () => {
    if (computer) await computerTab()
    const chat = await chatOnScreen(true)
    await tool(HOME_WS, chat, 'browser_navigate', { url: `${base}/quendalith` })
    const mine = (await open()).filter((p) => p.path === '/quendalith')
    expect(mine).toEqual([{ path: '/quendalith', memory: true }])
    const read = await tool(HOME_WS, chat, 'browser_read_page')
    expect(read).toContain('signed out')
    expect(read).toContain('quendalith')
    if (computer) expect((await open()).filter((p) => !p.memory)).toEqual([{ path: '/ordinary', memory: false }])
    // Its own tabs too, as in a project.
    await tool(HOME_WS, chat, 'browser_open_tab', { url: `${base}/plovenary` })
    await expect.poll(open).toContainEqual({ path: '/plovenary', memory: true })
    // Nothing of the Computer is its to open or to read.
    const tools = await rpc(HOME_WS, chat, 'tools/list', {})
    expect(tools).toContain('browser_navigate')
    expect(tools).not.toContain('computer_browser_open')
    expect(tools).not.toContain('computer_state')
    await page.waitForTimeout(1200)
    expect(await history()).not.toMatch(/quendalith|plovenary/)
    // Deleted: an agent still ending gets no pane, and never the ordinary one.
    await page.evaluate((c) => window.cove.chatDelete(c), chat)
    const before = await open()
    for (const [name, args] of [['browser_navigate', { url: `${base}/marrowick` }], ['browser_open_tab', { url: `${base}/marrowick` }], ['browser_read_page', {}], ['browser_screenshot', {}], ['browser_tabs', {}]] as const)
      expect(await tool(HOME_WS, chat, name, args), name).toContain('This chat was deleted')
    expect(before.filter((p) => p.memory)).toEqual([])
    expect(await open()).toEqual(before)
    // Another incognito chat still browses.
    const next = await chatOnScreen(true)
    await opened(HOME_WS, next, 'thornbeck', true)
  })

test('an ordinary chat in Chats still drives the Computer’s browser', async () => {
  await computerTab()
  const chat = await chatOnScreen(false)
  await tool(HOME_WS, chat, 'browser_navigate', { url: `${base}/plainpage` })
  expect(await open()).toEqual([{ path: '/plainpage', memory: false }])
  expect(await tool(HOME_WS, chat, 'browser_read_page')).toContain('signed in as ann')
  const tools = await rpc(HOME_WS, chat, 'tools/list', {})
  expect(tools).toContain('computer_browser_open')
})

test('moved into a browser project, its page never becomes the project’s address', async () => {
  const ws = await page.evaluate(async () => {
    const tree = await window.cove.storeTree()
    return (await window.cove.createBrowserWorkspace(tree[0].id, 'shop')).workspaceId
  })
  await page.reload()
  await page.waitForSelector('.sidebar')
  const address = (): Promise<string | null> =>
    page.evaluate(async (id) => (await window.cove.storeTree()).flatMap((g) => g.workspaces).find((w) => w.id === id)!.browserUrl, ws)
  const move = async (chatId: string): Promise<void> => {
    await app.evaluate(({ BrowserWindow }, to) => BrowserWindow.getAllWindows()[0].webContents.send('chat:move-request', to), { chatId, workspaceId: ws })
    await expect.poll(async () => (await page.evaluate((w) => window.cove.chatList(w), ws)).map((c) => c.id)).toContain(chatId)
  }
  const secret = await chatOnScreen(true)
  await move(secret)
  await opened(ws, secret, 'quendalith', true)
  await page.waitForTimeout(2500)
  expect.soft(await address()).toBeNull()
  // An ordinary chat's page still does: that is how the project opens where it was.
  const plain = await chatOnScreen(false)
  await move(plain)
  await opened(ws, plain, 'plainpage', false)
  await expect.poll(address).toBe(`${base}/plainpage`)
})
