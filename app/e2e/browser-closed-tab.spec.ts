import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, writeFileSync, rmSync, existsSync, readFileSync, readdirSync } from 'fs'
import { tmpdir } from 'os'
import { createServer, Server } from 'http'
import type { AddressInfo } from 'net'

/**
 * A closed tab's page is really gone, with the downloads that waited in it, and a pop-up without a link back
 * shows its page (Electron hands us that one; the Shift-click, where it does not, is in popup-window.test.ts). Driven by the agent's tools and the pages' own scripts: no clicks, no keys. The rules
 * themselves: main/browser-guards.test.ts, main/popup-window.test.ts.
 */

let app: ElectronApplication
let window: Page
let userDataDir: string
let projectDir: string
let mcpUrl: string
let wsId: string
let chatId: string
let site: Server
let siteUrl: string

const home = '<!doctype html><title>Forms</title><h1>Forms</h1>'

async function tool(name: string, args: Record<string, unknown> = {}): Promise<string> {
  const res = await fetch(
    `${mcpUrl}?ws=${encodeURIComponent(wsId)}&chat=${encodeURIComponent(chatId)}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream'
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args }
      })
    }
  )
  const text = await res.text()
  const json = text.startsWith('{')
    ? text
    : text
        .split('\n')
        .find((l) => l.startsWith('data: '))!
        .slice(6)
  const msg = JSON.parse(json) as {
    result?: { isError?: boolean; content: { text?: string }[] }
    error?: { message: string }
  }
  if (msg.error) throw new Error(msg.error.message)
  const out = msg.result!.content.map((c) => c.text ?? '').join('\n')
  if (msg.result!.isError) throw new Error(out)
  return out
}
const js = async (expression: string): Promise<unknown> =>
  JSON.parse((await tool('browser_evaluate', { expression })).split('\n')[0])

test.describe.configure({ mode: 'serial' })

test.beforeAll(async () => {
  userDataDir = mkdtempSync(join(tmpdir(), 'cove-closed-data-'))
  projectDir = mkdtempSync(join(tmpdir(), 'cove-closed-proj-'))
  writeFileSync(join(projectDir, 'README.md'), '# e2e\n')
  site = createServer((req, res) => {
    if (req.url?.endsWith('.pdf')) {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': 3_000_000, 'content-disposition': 'attachment' })
      return res.end(Buffer.alloc(3_000_000, 1))
    }
    res.writeHead(200, { 'Content-Type': 'text/html' })
    res.end(home)
  })
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()))
  siteUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`
  const urlFile = join(userDataDir, 'mcp-url.txt')
  app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: userDataDir,
      COVE_E2E_PROJECT: projectDir,
      COVE_E2E_MCP_URL_FILE: urlFile,
      NODE_ENV: 'production'
    }
  })
  window = await app.firstWindow()
  await window.waitForLoadState('domcontentloaded')
  await window.evaluate(() => {
    localStorage.setItem('cove.onboarded', '1')
    localStorage.setItem('cove.connectionsOffered', '1')
    localStorage.setItem('cove.stripApps.v1', '{"builtins":["browser"],"removed":[]}')
  })
  await window.reload()
  await window.waitForSelector('.sidebar', { timeout: 20_000 })
  await expect.poll(() => existsSync(urlFile)).toBe(true)
  mcpUrl = readFileSync(urlFile, 'utf8')
  const made = await window.evaluate(async () => {
    const tree = await window.cove.storeTree()
    const ws = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!
    return { wsId: ws.id, chatId: await window.cove.chatCreate(ws.id) }
  })
  wsId = made.wsId
  chatId = made.chatId
  await window.click('.sidebar-item:has-text("e2e-project")')
  await window.click('.toolbar-btn[data-tab="browser"]:visible')
  await expect(window.locator('.browser-address:visible')).toBeVisible({ timeout: 10_000 })
  expect(await tool('browser_navigate', { url: siteUrl })).toContain('Now at')
  await expect.poll(() => js('window.innerWidth > 200')).toBe(true)
})

test.afterAll(async () => {
  await app?.close()
  site?.close()
  for (const d of [userDataDir, projectDir]) rmSync(d, { recursive: true, force: true })
})

const windowCount = (): Promise<number> =>
  app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)

const rows = () => window.locator('.browser-bar.download:visible')
const waiting = (): number => {
  const d = join(userDataDir, 'browser-downloads')
  return existsSync(d) ? readdirSync(d).length : 0
}
const start = (n: number, name: string): Promise<unknown> =>
  js(`(() => { for (let i = 0; i < ${n}; i++) setTimeout(() => { const a = document.createElement('a'); a.href = '/${name}' + i + '.pdf'; a.download = ''; a.click() }, i * 60); return 1 })()`)
const pages = (path: string): Promise<number> =>
  app.evaluate(({ webContents }, u) => webContents.getAllWebContents().filter((w) => w.getURL() === u).length, siteUrl + path)

test('closing a tab ends its page and the downloads that waited there, and says when one is not started', async () => {
  await tool('browser_open_tab', { url: siteUrl + 'second' })
  await expect.poll(() => pages('second')).toBe(1)
  await expect.poll(() => js('location.pathname')).toBe('/second')
  await start(10, 'a')
  await expect(rows().filter({ hasText: 'wants to save' })).toHaveCount(8)
  await expect(rows().filter({ hasText: 'Not started: this page has too many downloads open' })).toHaveCount(1)
  // First in the list: under eight others it would be out of sight.
  await expect(rows().first()).toContainText('Not started')
  await expect(rows().filter({ hasText: '2 downloads' })).toHaveCount(1)
  expect(waiting()).toBe(8)
  if (process.env.LIMIT_SHOTS) await window.screenshot({ path: join(process.env.LIMIT_SHOTS, 'refused-light.png') })
  await tool('browser_close_tab')
  await expect.poll(() => pages('second')).toBe(0)
  await expect.poll(waiting).toBe(0)
  await expect(rows()).toHaveCount(0)
  // The tab that stays works as before.
  await expect.poll(() => js('location.href')).toBe(siteUrl)
  await start(1, 'b')
  await expect(rows()).toHaveCount(1)
  await rows().getByText('Don’t Save').click()
})

test('a pop-up without a link back shows its page', async () => {
  await js("(window.open('/alone', 'x', 'width=400,height=400,noopener'), 1)")
  await expect.poll(() => pages('alone')).toBe(1)
  const at = await app.evaluate(({ BrowserWindow, session }, u) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.getParentWindow())!
    const page = (win.contentView.children.at(-1) as Electron.WebContentsView).webContents
    return { own: page.getURL() === u, sameBrowser: page.session === session.fromPartition('persist:browser'), title: win.getTitle() }
  }, siteUrl + 'alone')
  expect(at).toEqual({ own: true, sameBrowser: true, title: new URL(siteUrl).host })
})
