import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, writeFileSync, rmSync, existsSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { createServer, Server, ServerResponse } from 'http'
import type { AddressInfo } from 'net'

/**
 * "Why does this keep spinning?": a page whose document loaded but which keeps one request
 * open (a long-poll) left wc.isLoading() true, so the reload button spun and the stop
 * square showed forever. The toolbar now reads "loaded" once the load event fires.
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
const open: ServerResponse[] = []

const longPoll = `<!doctype html><title>Poll</title>hello
<script>fetch('/hang').catch(() => {})</script>`

async function tool(
  name: string,
  args: Record<string, unknown> = {},
  chat = chatId
): Promise<string> {
  const res = await fetch(
    `${mcpUrl}?ws=${encodeURIComponent(wsId)}&chat=${encodeURIComponent(chat)}`,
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

test.describe.configure({ mode: 'serial' })

const loadingNow = (): Promise<boolean> =>
  window.evaluate(() =>
    [...document.querySelectorAll('.browser-reload-btn')].some(
      (el) => (el as HTMLElement).offsetParent !== null && el.classList.contains('loading')
    )
  )
const loadbars = (): Promise<number> => window.locator('.browser-loadbar:visible').count()
const shot = (name: string): Promise<Buffer> =>
  window.screenshot({ path: join(process.cwd(), 'test-results', name) })

test.beforeAll(async () => {
  userDataDir = mkdtempSync(join(tmpdir(), 'cove-spin-data-'))
  projectDir = mkdtempSync(join(tmpdir(), 'cove-spin-proj-'))
  writeFileSync(join(projectDir, 'README.md'), '# e2e\n')
  site = createServer((req, res) => {
    if (req.url === '/stall.png') {
      open.push(res)
      res.writeHead(200, { 'Content-Type': 'image/png' })
      res.write('x')
      return
    }
    if (req.url === '/hang') {
      open.push(res)
      res.writeHead(200, { 'Content-Type': 'text/plain' })
      res.write('x')
      return
    }
    if (req.url === '/redir') {
      res.writeHead(302, { Location: '/poll' })
      return void res.end()
    }
    if (req.url === '/slow') {
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.write('<title>Slow</title>start')
      setTimeout(() => res.end(' done'), 3500)
      return
    }
    res.writeHead(200, { 'Content-Type': 'text/html' })
    res.end(
      req.url === '/img'
        ? '<title>Img</title>hi<img src="/stall.png">'
        : req.url === '/poll'
          ? longPoll
          : '<title>Plain</title>plain'
    )
  })
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()))
  siteUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}`
  const urlFile = join(userDataDir, 'mcp-url.txt')
  const env = { ...process.env } as Record<string, string>
  delete env.ELECTRON_RUN_AS_NODE // set only when this runner is itself Electron-as-node
  app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...env,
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
    localStorage.setItem('cove.stripApps.v1', '{"builtins":["browser"],"removed":[]}')
    localStorage.setItem('cove.connectionsOffered', '1')
    localStorage.setItem('cove.e2e', '1')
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
})

test.afterAll(async () => {
  for (const r of open) r.destroy()
  await app?.close()
  site?.close()
  rmSync(userDataDir, { recursive: true, force: true })
  rmSync(projectDir, { recursive: true, force: true })
})

test('long-poll page: toolbar shows loaded after the load event', async () => {
  expect(await tool('browser_navigate', { url: siteUrl + '/poll' })).toContain('Now at')
  await expect.poll(() => open.length).toBeGreaterThan(0) // the poll really is open
  await expect.poll(loadingNow, { timeout: 8000 }).toBe(false)
  expect(await loadbars()).toBe(0)
  await shot('spinner-after-poll.png')
})

test('stalled image: toolbar shows loaded once the document is ready', async () => {
  const before = open.length
  void tool('browser_navigate', { url: siteUrl + '/img' }).catch(() => {})
  await expect.poll(() => open.length).toBeGreaterThan(before)
  await expect.poll(loadingNow, { timeout: 12_000 }).toBe(false)
  // let the navigate call that waited for the stalled image return before the next test
  for (const r of open) r.destroy()
  await new Promise((r) => setTimeout(r, 500))
})

test('slow main document still shows loading, then ends', async () => {
  void tool('browser_navigate', { url: siteUrl + '/slow' }).catch(() => {})
  await expect.poll(loadingNow, { timeout: 3000 }).toBe(true)
  await shot('spinner-slow.png')
  await expect.poll(loadingNow, { timeout: 10_000 }).toBe(false)
})

test('redirect to a long-poll page ends too', async () => {
  const before = open.length
  await tool('browser_navigate', { url: siteUrl + '/redir' })
  await expect.poll(() => open.length).toBeGreaterThan(before)
  await expect.poll(loadingNow, { timeout: 8000 }).toBe(false)
})

test('agent navigation to a long-poll page ends, and a reload ends again', async () => {
  await tool('browser_navigate', { url: siteUrl + '/plain' })
  await expect.poll(loadingNow, { timeout: 8000 }).toBe(false)
  const before = open.length
  await tool('browser_navigate', { url: siteUrl + '/poll' })
  await expect.poll(() => open.length).toBeGreaterThan(before)
  await expect.poll(loadingNow, { timeout: 8000 }).toBe(false)
  await window.locator('.browser-reload-btn:visible').first().click()
  await expect.poll(loadingNow, { timeout: 8000 }).toBe(false)
})

/** The pane main created last (its log names it). */
const paneOnScreen = (): string => {
  const log = readFileSync(join(userDataDir, 'pane-debug.log'), 'utf8')
  const made = [...log.matchAll(/ create (\S+) /g)].map((m) => m[1])
  return made[made.length - 1]
}

test('a missed "loaded" event does not leave the spinner on', async () => {
  // A quiet page: once loaded it sends nothing more, so nothing would correct a stale state.
  await tool('browser_navigate', { url: siteUrl + '/plain' })
  await expect.poll(loadingNow, { timeout: 8000 }).toBe(false)
  // The window hears "loading" and then never the event that ended it (what a pane
  // re-subscribing mid-load, or a chat switch, used to leave behind).
  await app.evaluate(({ BrowserWindow }, id) => {
    for (const w of BrowserWindow.getAllWindows())
      w.webContents.send(`browser:state:${id}`, {
        url: 'http://stale/',
        title: 'Stale',
        canGoBack: false,
        canGoForward: false,
        loading: true
      })
  }, paneOnScreen())
  await window.waitForTimeout(300)
  await expect.poll(loadingNow, { timeout: 2000 }).toBe(true)
  await shot('spinner-stale.png')
  // The toolbar checks with main while it spins, and main knows the page has loaded.
  await expect.poll(loadingNow, { timeout: 5000 }).toBe(false)
  await expect(window.locator('.browser-address:visible')).toHaveValue(/\/plain/)
  await shot('spinner-stale-recovered.png')
})

test('a page an agent opened while its chat was off screen reports to the toolbar', async () => {
  // Chat B is not on screen: its agent's navigate makes a hidden (offscreen) page.
  const chatB = await window.evaluate((ws) => window.cove.chatCreate(ws), wsId)
  await tool('browser_navigate', { url: siteUrl + '/plain' }, chatB)
  // The person opens chat B: its toolbar adopts that page and must follow it from now on.
  await window.evaluate(
    ([ws, c]) =>
      (
        window as unknown as {
          __store: { getState: () => { selectChat: (w: string, c: string) => void } }
        }
      ).__store
        .getState()
        .selectChat(ws, c),
    [wsId, chatB]
  )
  const addr = window.locator('.browser-address:visible')
  if (!(await addr.isVisible().catch(() => false)))
    await window.click('.toolbar-btn[data-tab="browser"]:visible')
  await expect(addr).toHaveValue(/\/plain/, { timeout: 10_000 })
  void tool('browser_navigate', { url: siteUrl + '/slow' }, chatB).catch(() => {})
  await expect.poll(loadingNow, { timeout: 3000 }).toBe(true)
  await expect(addr).toHaveValue(/\/slow/, { timeout: 5000 })
  await expect.poll(loadingNow, { timeout: 10_000 }).toBe(false)
  await expect(window.locator('.cbt-tab.on')).toContainText('Slow')
  await shot('spinner-adopted-page.png')
})
