import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, writeFileSync, rmSync, existsSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { createServer, Server } from 'http'
import type { AddressInfo } from 'net'

/**
 * The browser pane's "fit" option is responsive, not scaled: the page's viewport
 * is the pane's own width at 100%, so media queries fire as the pane resizes and
 * text keeps its real size. Device modes keep a real viewport of their width.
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

let bp = 700
const page =
  (): string => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Responsive</title><style>
  body{font:16px system-ui;margin:0} #mode::after{content:'wide'}
  @media (max-width: ${bp}px){ #mode::after{content:'narrow'} }
</style><p id="mode"></p>`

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
    result?: { isError?: boolean; content: { text?: string; data?: string }[] }
    error?: { message: string }
  }
  if (msg.error) throw new Error(msg.error.message)
  const out = msg.result!.content.map((c) => c.text ?? c.data ?? '').join('\n')
  if (msg.result!.isError) throw new Error(out)
  return out
}
const js = async (expression: string): Promise<unknown> =>
  JSON.parse((await tool('browser_evaluate', { expression })).split('\n')[0])
/** The page's layout width, its zoom-independent font size, and which media query matched. */
const probe = (): Promise<unknown> =>
  js(
    `JSON.stringify({ w: innerWidth, mode: document.getElementById('mode') ? getComputedStyle(document.getElementById('mode'), '::after').content : '' })`
  ).then((s) => JSON.parse(s as string))
const paneWidth = (): Promise<number> =>
  window.evaluate(() =>
    Math.round(document.querySelector('.browser-host:not([hidden])')!.getBoundingClientRect().width)
  )

test.describe.configure({ mode: 'serial' })

test.beforeAll(async () => {
  userDataDir = mkdtempSync(join(tmpdir(), 'cove-bresp-data-'))
  projectDir = mkdtempSync(join(tmpdir(), 'cove-bresp-proj-'))
  writeFileSync(join(projectDir, 'README.md'), '# e2e\n')
  site = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' })
    res.end(page())
  })
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()))
  siteUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`
  const urlFile = join(userDataDir, 'mcp-url.txt')
  app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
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
    // The Browser is not in a new project's strip by itself.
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
})

test.afterAll(async () => {
  await app?.close()
  site?.close()
  for (const d of [userDataDir, projectDir]) rmSync(d, { recursive: true, force: true })
})

const setWindowWidth = (width: number): Promise<void> =>
  app.evaluate(({ BrowserWindow }, w) => {
    const win = BrowserWindow.getAllWindows()[0]
    const [, h] = win.getSize()
    win.setSize(w, h)
  }, width)

test('fit: the page lays out at the pane width, unscaled, and reflows on resize', async () => {
  await tool('browser_set_viewport', { viewport: 'fit' })
  await setWindowWidth(1500)
  await expect.poll(async () => ((await probe()) as { w: number }).w).toBe(await paneWidth())
  await expect(window.locator('.browser-zoom-level:visible')).toHaveText('100%')
  const wideW = ((await probe()) as { w: number }).w
  // innerWidth == the pane width at 100% means 1 CSS px is 1 pane px: unscaled.
  // A breakpoint 60px under the pane: wide now, narrow once the pane shrinks past it.
  bp = wideW - 60
  await tool('browser_navigate', { url: siteUrl })
  await expect.poll(async () => ((await probe()) as { mode: string }).mode).toBe('"wide"')

  await setWindowWidth(1000)
  await expect
    .poll(
      async () => {
        const p = (await probe()) as { w: number }
        return p.w === (await paneWidth()) && p.w < bp
      },
      { timeout: 10_000 }
    )
    .toBe(true)
  expect(((await probe()) as { mode: string }).mode).toBe('"narrow"')
})

test('device modes keep a real viewport of their own width', async () => {
  // Wide enough that the fit-to-pane zoom stays above Chromium's 25% floor.
  await setWindowWidth(1500)
  await tool('browser_set_viewport', { viewport: 'desktop' })
  await expect
    .poll(async () => Math.abs(((await probe()) as { w: number }).w - 1440))
    .toBeLessThanOrEqual(2)
  await tool('browser_set_viewport', { viewport: 'mobile' })
  await expect
    .poll(async () => Math.abs(((await probe()) as { w: number }).w - 390))
    .toBeLessThanOrEqual(2)
})

test('back to fit drops the device zoom; the zoom control still works on its own', async () => {
  await tool('browser_set_viewport', { viewport: 'fit' })
  await expect.poll(async () => ((await probe()) as { w: number }).w).toBe(await paneWidth())
  await expect(window.locator('.browser-zoom-level:visible')).toHaveText('100%')
  const base = ((await probe()) as { w: number }).w
  await window.locator('.browser-zoom .browser-nav-btn:visible', { hasText: '+' }).click()
  await expect(window.locator('.browser-zoom-level:visible')).toHaveText('110%')
  await expect.poll(async () => ((await probe()) as { w: number }).w).toBe(Math.round(base / 1.1))
  await window.locator('.browser-zoom-level:visible').click()
  await expect(window.locator('.browser-zoom-level:visible')).toHaveText('100%')
  await expect.poll(async () => ((await probe()) as { w: number }).w).toBe(base)
  // The agent's screenshot of the pane still works in fit mode.
  expect(await tool('browser_screenshot')).toBeTruthy()
})
