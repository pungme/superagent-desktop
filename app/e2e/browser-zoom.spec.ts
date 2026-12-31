import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, writeFileSync, rmSync, existsSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { createServer, Server } from 'http'
import type { AddressInfo } from 'net'

/**
 * A page on screen has the zoom its toolbar says. Chromium has one zoom per site, shared by every page on it and kept
 * on disk, so another chat, a sleep (4 s here) or a restart could change it behind the toolbar (main/browser.ts,
 * holdZoom). Buttons are pressed by the page's own script: no clicks, no keys. Pictures: ZOOM_SHOTS, SHOT_TAG.
 */
let app: ElectronApplication
let window: Page
let site: Server
let siteUrl: string
let mcpUrl: string
let wsId: string
let chatId: string
const userDataDir = mkdtempSync(join(tmpdir(), 'cove-zoom-data-'))
const projectDir = mkdtempSync(join(tmpdir(), 'cove-zoom-proj-'))
const picture = join(projectDir, 'drawing.svg')
const pictureUrl = `file://${encodeURI(picture)}`

async function tool(name: string, args: Record<string, unknown> = {}): Promise<void> {
  const res = await fetch(`${mcpUrl}?ws=${encodeURIComponent(wsId)}&chat=${encodeURIComponent(chatId)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
  })
  const text = await res.text()
  if (!res.ok || /"isError":\s*true|"error":\s*\{/.test(text)) throw new Error(`${name}: ${text.slice(0, 300)}`)
}

async function launch(): Promise<void> {
  const urlFile = join(userDataDir, 'mcp-url.txt')
  rmSync(urlFile, { force: true })
  app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: userDataDir,
      COVE_E2E_PROJECT: projectDir,
      COVE_E2E_MCP_URL_FILE: urlFile,
      COVE_E2E_PANE_IDLE_MS: '4000',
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
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((x) => !x.getParentWindow())!
    win.isFocused = () => true
    win.setContentSize(1900, 800)
  })
  wsId = await window.evaluate(
    async () => (await window.cove.storeTree()).flatMap((g) => g.workspaces).find((w) => w.path && w.name === 'e2e-project')!.id
  )
}

test.beforeAll(async () => {
  writeFileSync(
    picture,
    '<svg xmlns="http://www.w3.org/2000/svg" width="560" height="360"><rect width="560" height="360" rx="24" fill="#0f766e"/><text x="60" y="200" font-size="64" font-family="Helvetica" fill="#fff">Floor plan</text></svg>'
  )
  site = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' })
    res.end(
      `<!doctype html><title>Shop ${req.url}</title><body style="margin:0;font:18px Helvetica;background:#fff"><div style="background:#0f766e;color:#fff;padding:28px;font-size:32px">Shop</div><p style="padding:0 28px">Page ${req.url}</p>`
    )
  })
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()))
  siteUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`
  await launch()
})
test.afterAll(async () => {
  await app?.close()
  site?.closeAllConnections()
  site?.close()
  for (const d of [userDataDir, projectDir]) rmSync(d, { recursive: true, force: true })
})

const newChat = (): Promise<string> => window.evaluate((w) => window.cove.chatCreate(w), wsId)
const show = async (id: string): Promise<void> => {
  chatId = id
  await tool('app_open_chat', { chatId: id })
}
const press = (title: string): Promise<void> =>
  window.locator(`.browser-toolbar:visible [title^="${title}"]`).evaluate((b: HTMLElement) => b.click())
/** The page on screen: its address, its real zoom, and what the toolbar says (null while a frame owns it). */
const seen = async (): Promise<{ url: string; page: number; says: string | null }> => ({
  ...(await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => !w.getParentWindow())!
    // A page an agent works in out of sight is parked at the window's edge, one pixel in.
    const { width } = win.getContentBounds()
    const wcs = win.contentView.children
      .filter((v) => v.getBounds().x >= 0 && v.getBounds().x < width - 50)
      .map((v) => (v as Electron.WebContentsView).webContents)
    const wc = wcs.find((w) => /^(https?|file):/.test(w?.getURL() ?? '') && w !== win.webContents && !w.getURL().includes('renderer/index.html'))
    return { url: wc?.getURL() ?? '', page: Math.round((wc?.getZoomFactor() ?? 0) * 100) / 100 }
  })),
  says: await window.evaluate(
    () => [...document.querySelectorAll('.browser-zoom-level')].find((e) => e.checkVisibility())?.textContent ?? null
  )
})
const at = (url: string, page: number): { url: string; page: number; says: string } => ({
  url,
  page,
  says: `${Math.round(page * 100)}%`
})
/** Settled: a wake or a load may still change it a moment later. */
const settled = async (url: string): Promise<ReturnType<typeof at>> => {
  await expect.poll(async () => (await seen()).url, { timeout: 10_000 }).toBe(url)
  await window.waitForTimeout(1200)
  return (await seen()) as ReturnType<typeof at>
}
const pages = (url: string): Promise<number> =>
  app.evaluate(({ webContents }, u) => webContents.getAllWebContents().filter((w) => w.getURL() === u).length, url)
/** Away until the page sleeps: its process is gone. */
const sleep = async (url: string, other: string): Promise<void> => {
  await show(other)
  await expect.poll(() => pages(url), { timeout: 25_000 }).toBe(0)
}

async function shots(name: string): Promise<void> {
  if (!process.env.ZOOM_SHOTS) return
  for (const theme of ['light', 'dark'] as const) {
    await tool('app_set_setting', { setting: 'theme', value: theme })
    await window.waitForTimeout(500)
    const base = (await window.screenshot()).toString('base64')
    const parts = await app.evaluate(async ({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((w) => !w.getParentWindow())!
      const { width, height } = win.getContentBounds()
      const out = [{ x: 0, y: 0, w: width, h: height, png: '' }]
      for (const v of win.contentView.children) {
        const b = v.getBounds()
        const wc = (v as Electron.WebContentsView).webContents
        if (b.width < 50 || b.x < 0 || b.x >= width - 50 || !/^(https?|file):/.test(wc?.getURL() ?? '')) continue
        out.push({ x: b.x, y: b.y, w: b.width, h: b.height, png: (await wc.capturePage()).toPNG().toString('base64') })
      }
      return out
    })
    parts[0].png = base
    writeFileSync(join(process.env.ZOOM_SHOTS, `${name}-${process.env.SHOT_TAG ?? 'after'}-${theme}.json`), JSON.stringify(parts))
  }
}

test('a picture left in a frame until its page sleeps comes back at its own size', async () => {
  test.setTimeout(120_000)
  const other = await newChat()
  const chat = await newChat()
  await show(chat)
  await tool('open_file', { path: picture })
  expect(await settled(pictureUrl)).toEqual(at(pictureUrl, 1))
  for (const size of ['Desktop', 'Mobile']) {
    await press(size)
    await expect.poll(async () => (await seen()).page).toBeLessThan(0.95)
    await sleep(pictureUrl, other)
    await show(chat)
    expect.soft(await settled(pictureUrl), `${size}, back after a sleep`).toEqual(at(pictureUrl, 1))
    if (size === 'Desktop') await shots('sleep')
  }
})

test("the person's own zoom is there after a sleep, and the toolbar says it", async () => {
  test.setTimeout(90_000)
  const other = await newChat()
  const chat = await newChat()
  const url = siteUrl + 'own'
  await show(chat)
  await tool('browser_navigate', { url })
  await press('Responsive')
  await expect.poll(seen, { timeout: 8000 }).toEqual(at(url, 1))
  await press('Zoom in')
  await press('Zoom in')
  await expect.poll(seen).toEqual(at(url, 1.2))
  await sleep(url, other)
  await show(chat)
  expect.soft(await settled(url)).toEqual(at(url, 1.2))
  // The next page of the site too, and back to 100% when the person says so.
  await tool('browser_navigate', { url: siteUrl + 'own2' })
  expect.soft(await settled(siteUrl + 'own2')).toEqual(at(siteUrl + 'own2', 1.2))
  await press('Reset zoom')
  await expect.poll(seen).toEqual(at(siteUrl + 'own2', 1))
})

test('two chats on one site keep each their own zoom', async () => {
  test.setTimeout(90_000)
  const [a, b, c] = [await newChat(), await newChat(), await newChat()]
  const [ua, ub, uc] = ['a', 'b', 'c'].map((x) => siteUrl + x)
  await show(a)
  await tool('browser_navigate', { url: ua })
  await press('Responsive')
  await expect.poll(seen, { timeout: 8000 }).toEqual(at(ua, 1))
  await show(b)
  await tool('browser_navigate', { url: ub })
  await press('Desktop')
  await expect.poll(async () => (await seen()).page).toBeLessThan(0.95)
  const framed = (await seen()).page
  await show(a)
  expect.soft(await settled(ua), 'A, after B in Desktop').toEqual(at(ua, 1))
  await shots('two-chats')
  // B still has its frame.
  await show(b)
  expect.soft(await settled(ub), 'B, in its frame').toEqual({ url: ub, page: framed, says: null })
  // The person's own zoom in C changes neither.
  await show(c)
  await tool('browser_navigate', { url: uc })
  await press('Responsive')
  await expect.poll(async () => (await seen()).says, { timeout: 8000 }).toBe('100%')
  await press('Zoom in')
  await expect.poll(seen).toEqual(at(uc, 1.1))
  await show(a)
  expect.soft(await settled(ua), 'A, after C at 110%').toEqual(at(ua, 1))
  await show(c)
  expect.soft(await settled(uc), 'C, at its own').toEqual(at(uc, 1.1))
  // A page that loads out of sight takes nothing from the one on screen.
  chatId = b
  await tool('browser_navigate', { url: siteUrl + 'b2' })
  await window.waitForTimeout(1000)
  expect.soft(await seen(), 'C, while B loads behind it').toEqual(at(uc, 1.1))
})

test("after a restart the person's zoom is kept and said; a frame's is not", async () => {
  test.setTimeout(120_000)
  const own = await newChat()
  const url = siteUrl + 'kept'
  await show(own)
  await tool('browser_navigate', { url })
  await press('Responsive')
  await press('Reset zoom')
  await press('Zoom in')
  await press('Zoom in')
  await expect.poll(seen, { timeout: 8000 }).toEqual(at(url, 1.2))
  await window.waitForTimeout(1500)
  await app.close()
  await launch()
  await show(own)
  expect.soft(await settled(url), 'own zoom').toEqual(at(url, 1.2))

  await press('Desktop')
  await expect.poll(async () => (await seen()).page).toBeLessThan(0.95)
  await window.evaluate((id) => localStorage.setItem(id, 'none'), await window.evaluate(() => {
    const el = [...document.querySelectorAll<HTMLElement>('.browser-host')].find((e) => e.checkVisibility())!
    return `viewport:${el.dataset.paneId}`
  }))
  await window.waitForTimeout(1500)
  await app.close()
  await launch()
  await show(own)
  expect.soft(await settled(url), "a frame's").toEqual(at(url, 1))
})
