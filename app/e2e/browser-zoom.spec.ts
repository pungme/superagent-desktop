import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, writeFileSync, rmSync, existsSync, readFileSync, readdirSync } from 'fs'
import { tmpdir } from 'os'
import { createServer, Server } from 'http'
import type { AddressInfo } from 'net'
import { zoomSite } from '../src/shared/page-zoom'

/**
 * A page on screen has the zoom its toolbar says. Chromium has one zoom per site, shared by every page on it and kept
 * on disk, so another chat, a sleep (4 s here) or a restart could change it behind the toolbar (main/browser.ts,
 * holdZoom). The person's zoom is kept per site, a frame's scale never, and a PDF's is its viewer's. Buttons are pressed by the page's own script: no clicks, no keys. Pictures: ZOOM_SHOTS, SHOT_TAG.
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
    args: ['--use-mock-keychain', '--password-store=basic', '--host-resolver-rules=MAP constructor 127.0.0.1, MAP __proto__ 127.0.0.1', join(__dirname, '..', 'out', 'main', 'index.js')],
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
    if (req.url === '/invoice') {
      res.writeHead(200, { 'Content-Type': 'application/pdf' })
      return void res.end(pdf('Invoice'))
    }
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

/** A one-page PDF with a word and a box on it. */
function pdf(text: string): Buffer {
  const draw = `0.06 0.46 0.43 rg 40 420 320 120 re f 1 1 1 rg BT /F1 28 Tf 60 470 Td (${text}) Tj ET`
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 580] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ]
  let out = '%PDF-1.4\n'
  const at = objects.map((o, i) => {
    const start = out.length
    out += `${i + 1} 0 obj\n${o}\nendobj\n`
    return start
  })
  const xref = out.length
  out += `xref\n0 6\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}`
  return Buffer.from(out + `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`)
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

test('two chats on one site: a frame in one leaves the other alone, the person\'s zoom is the site\'s in both', async () => {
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
  // The person's own zoom in C is the site's, as in any browser: A has it too, and says it. B keeps its frame.
  await show(c)
  await tool('browser_navigate', { url: uc })
  await press('Responsive')
  await expect.poll(async () => (await seen()).says, { timeout: 8000 }).toBe('100%')
  await press('Zoom in')
  await expect.poll(seen).toEqual(at(uc, 1.1))
  await show(a)
  expect.soft(await settled(ua), 'A, after C at 110%').toEqual(at(ua, 1.1))
  await show(b)
  expect.soft(await settled(ub), 'B, after C at 110%').toEqual({ url: ub, page: framed, says: null })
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

  await press('Reset zoom')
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

/** Opens in the pane's own width: the default is the Desktop frame. */
const responsiveChat = async (incognito = false): Promise<string> => {
  const id = incognito ? await window.evaluate((w) => window.cove.chatCreate(w, undefined, true), wsId) : await newChat()
  await window.evaluate((k) => localStorage.setItem(k, 'none'), `viewport:${wsId}::${id}`)
  return id
}

test("a tab that moves to another site takes that site's zoom and leaves both as they were", async () => {
  test.setTimeout(90_000)
  const first = siteUrl
  const second = siteUrl.replace('127.0.0.1', 'localhost')
  const [a, b, c] = [await responsiveChat(), await responsiveChat(), await responsiveChat()]
  await show(a)
  await tool('browser_navigate', { url: first + 'one' })
  await settled(first + 'one')
  await press('Reset zoom')
  for (let i = 0; i < 5; i++) await press('Zoom in')
  await expect.poll(seen).toEqual(at(first + 'one', 1.5))
  await show(b)
  await tool('browser_navigate', { url: second + 'two' })
  expect.soft(await settled(second + 'two'), 'the second site').toEqual(at(second + 'two', 1))
  await tool('browser_navigate', { url: first + 'three' })
  expect.soft(await settled(first + 'three'), 'on to the first').toEqual(at(first + 'three', 1.5))
  await shots('two-sites')
  await tool('browser_back')
  expect.soft(await settled(second + 'two'), 'back on the second').toEqual(at(second + 'two', 1))
  await show(c)
  await tool('browser_navigate', { url: first + 'four' })
  expect.soft(await settled(first + 'four'), 'a new chat on the first').toEqual(at(first + 'four', 1.5))
  // Through a frame and back: the person's zoom for the site is still there.
  await press('Desktop')
  await expect.poll(async () => (await seen()).page).toBeLessThan(0.95)
  await press('Responsive')
  await expect.poll(seen).toEqual(at(first + 'four', 1.5))
  await press('Reset zoom')
})

test("a frame's scale that is a whole step is not taken for the person's zoom", async () => {
  test.setTimeout(90_000)
  const [a, b] = [await newChat(), await responsiveChat()]
  await show(a)
  await tool('browser_navigate', { url: siteUrl + 'half' })
  await press('Desktop')
  // The Desktop frame in a pane of 764 is exactly half size.
  const paneWidth = (): Promise<number> =>
    window.evaluate(() => [...document.querySelectorAll<HTMLElement>('.browser-host')].find((e) => e.checkVisibility())!.clientWidth)
  let width = 1900
  for (let i = 0; i < 12 && (await paneWidth()) !== 764; i++) {
    width += Math.round((764 - (await paneWidth())) * 1.5) || 1
    await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows().find((x) => !x.getParentWindow())!.setContentSize(w, 800), width)
    await window.waitForTimeout(400)
  }
  await expect.poll(async () => (await seen()).page).toBe(0.5)
  await show(b)
  await tool('browser_navigate', { url: siteUrl + 'whole' })
  expect(await settled(siteUrl + 'whole')).toEqual(at(siteUrl + 'whole', 1))
})

test('the zoom buttons zoom a PDF, and the toolbar says no number there', async () => {
  test.setTimeout(90_000)
  const path = join(projectDir, 'report.pdf')
  writeFileSync(path, pdf('Quarterly report'))
  const url = `file://${encodeURI(path)}`
  /** The size the PDF is drawn at, from its viewer. */
  const drawn = (): Promise<number> =>
    app.evaluate(async ({ webContents }, u) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL() === u)
      const viewer = wc?.mainFrame.framesInSubtree.find((f) => f.url.startsWith('chrome-extension://'))
      const z = (await viewer?.executeJavaScript("document.querySelector('pdf-viewer')?.viewport?.getZoom() ?? 0")) as number
      return Math.round((z ?? 0) * 100) / 100
    }, url)
  const says = async (): Promise<string | null> => (await seen()).says
  const chat = await newChat()
  await show(chat)
  await tool('open_file', { path })
  await expect.poll(async () => (await seen()).url).toBe(url)
  await expect.poll(drawn, { timeout: 10_000 }).toBeGreaterThan(0)
  await window.waitForTimeout(1500)
  const fit = await drawn()
  expect.soft(await says()).toBe('Fit')
  await press('Zoom out')
  await press('Zoom out')
  await window.waitForTimeout(600)
  const small = await drawn()
  expect.soft(small, 'two steps out').toBeLessThan(fit)
  await shots('pdf')
  await press('Zoom in')
  await expect.soft.poll(drawn, { message: 'a step in', timeout: 3000 }).toBeGreaterThan(small)
  await window.locator('.browser-zoom-level:visible').evaluate((b: HTMLElement) => b.click())
  await expect.soft.poll(drawn, { message: 'fit', timeout: 3000 }).toBe(fit)
  // The size it was given is still there when the chat is shown again, and it can be read after a frame.
  await press('Zoom out')
  await window.waitForTimeout(600)
  const chosen = await drawn()
  await show(await newChat())
  await expect.poll(async () => (await seen()).url).toBe('')
  await show(chat)
  await expect.poll(async () => (await seen()).url).toBe(url)
  await window.waitForTimeout(1000)
  expect.soft(await drawn(), 'chat shown again').toBe(chosen)
  await press('Desktop')
  await window.waitForTimeout(800)
  await press('Responsive')
  await window.waitForTimeout(800)
  await window.locator('.browser-zoom-level:visible').evaluate((b: HTMLElement) => b.click())
  await expect.soft.poll(drawn, { message: 'fit after a frame', timeout: 3000 }).toBe(fit)
  await shots('pdf-fit')
  // A site after it says its number again.
  await tool('browser_navigate', { url: siteUrl + 'after' })
  await press('Responsive')
  await expect.poll(says, { timeout: 8000 }).toBe('100%')
  // Another PDF, sent by the site under a name that does not say so.
  await tool('browser_navigate', { url: siteUrl + 'invoice' })
  await expect.soft.poll(says, { timeout: 8000 }).toBe('Fit')
})

/** Is this in the database files on disk? A zoom is kept as `"host":1.2`. */
const onDisk = (text: string): boolean =>
  readdirSync(userDataDir)
    .filter((f) => /\.db(-wal)?$/.test(f))
    .some((f) => readFileSync(join(userDataDir, f)).includes(text))

test("an incognito chat's zoom is never written down and ends with the chat; it starts from the saved one", async () => {
  test.setTimeout(90_000)
  const known = siteUrl.replace('127.0.0.1', 'known.localhost') + 'x'
  const secret = siteUrl.replace('127.0.0.1', 'secret.localhost') + 'x'
  const photo = join(projectDir, 'private.svg')
  writeFileSync(photo, readFileSync(picture))
  const [plain, hidden] = [await responsiveChat(), await responsiveChat(true)]
  await show(plain)
  await tool('browser_navigate', { url: known })
  await settled(known)
  await press('Zoom in')
  await press('Zoom in')
  await expect.poll(seen).toEqual(at(known, 1.2))

  await show(hidden)
  await tool('browser_navigate', { url: known })
  expect.soft(await settled(known), 'incognito, the saved zoom').toEqual(at(known, 1.2))
  await press('Reset zoom')
  await expect.poll(seen, { message: 'its own 100% over the saved 120%' }).toEqual(at(known, 1))
  await tool('browser_navigate', { url: secret })
  await settled(secret)
  for (let i = 0; i < 4; i++) await press('Zoom in')
  await expect.poll(seen).toEqual(at(secret, 1.4))
  await tool('open_file', { path: photo })
  await settled(`file://${encodeURI(photo)}`)
  await press('Zoom in')
  // Kept for the chat while it is open, also when it was left for another one.
  await show(plain)
  expect.soft(await settled(known), 'the ordinary chat').toEqual(at(known, 1.2))
  await tool('browser_navigate', { url: secret })
  expect.soft(await settled(secret), 'the ordinary chat on the other site').toEqual(at(secret, 1))
  await show(hidden)
  await tool('browser_navigate', { url: secret })
  expect.soft(await settled(secret), 'incognito, back').toEqual(at(secret, 1.4))

  // As closing the chat does it (state.ts), and then the same pane again: nothing is left of its zoom.
  await show(plain)
  await window.evaluate((p) => window.cove.browserDestroyWorkspace(p), `${wsId}::${hidden}`)
  await show(hidden)
  await tool('browser_navigate', { url: secret })
  expect.soft(await settled(secret), 'after it was closed').toEqual(at(secret, 1))
  await press('Zoom in')
  await expect.soft.poll(seen).toEqual(at(secret, 1.1))

  await app.close()
  expect(onDisk('"known.localhost":1.2'), 'the ordinary zoom is saved').toBe(true)
  expect.soft(onDisk('"secret.localhost":1.'), "the incognito chat's site").toBe(false)
  expect.soft(onDisk(`"${zoomSite(`file://${encodeURI(photo)}`)}":1.`), "the incognito chat's file").toBe(false)
  await launch()
})

test('a host with a name JavaScript knows is zoomed like any other, also in an incognito chat', async () => {
  test.setTimeout(60_000)
  for (const [host, incognito] of [['constructor', false], ['__proto__', false], ['constructor', true], ['__proto__', true]] as const) {
    const url = siteUrl.replace('127.0.0.1', host) + 'x'
    await show(await responsiveChat(incognito))
    await tool('browser_navigate', { url })
    expect.soft(await settled(url), host).toEqual(at(url, 1))
    await press('Zoom in')
    await expect.soft.poll(seen, { timeout: 3000 }).toEqual(at(url, 1.1))
    await press('Reset zoom')
  }
})

test("a local file's zoom is kept without its path", async () => {
  test.setTimeout(60_000)
  const photo = join(projectDir, 'tax-paper.svg')
  writeFileSync(photo, readFileSync(picture))
  const url = `file://${encodeURI(photo)}`
  const chat = await responsiveChat()
  await show(chat)
  await tool('open_file', { path: photo })
  await settled(url)
  await press('Zoom in')
  await press('Zoom in')
  await expect.poll(seen).toEqual(at(url, 1.2))
  await app.close()
  expect.soft(onDisk('tax-paper.svg":1.'), 'its path in the list').toBe(false)
  expect.soft(onDisk(`"${zoomSite(url)}":1.2`), 'its hash in the list').toBe(true)
  await launch()
  await show(chat)
  expect(await settled(url), 'still kept').toEqual(at(url, 1.2))
})

/** The person's menu under the lock, and their yes to its question (both native, answered here). */
async function clearThisSite(): Promise<void> {
  await app.evaluate(({ dialog, Menu }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as never
    const build = Menu.buildFromTemplate.bind(Menu)
    Menu.buildFromTemplate = (t) => {
      const m = build(t)
      m.popup = () => (m.items.find((i) => i.label.startsWith('Clear What This Site')) as unknown as { click: () => void })?.click()
      return m
    }
  })
  await window.locator('.browser-lock:visible').evaluate((b: HTMLElement) => b.click())
}

test("clearing a site in an incognito chat leaves the ordinary chats' zoom of it", async () => {
  test.setTimeout(60_000)
  const site = siteUrl.replace('127.0.0.1', 'shared.localhost') + 'x'
  const [plain, hidden] = [await responsiveChat(), await responsiveChat(true)]
  await show(plain)
  await tool('browser_navigate', { url: site })
  await settled(site)
  await press('Zoom in')
  await press('Zoom in')
  await expect.poll(seen).toEqual(at(site, 1.2))
  await show(hidden)
  await tool('browser_navigate', { url: site })
  await settled(site)
  await press('Zoom in')
  await press('Zoom in')
  await expect.poll(seen).toEqual(at(site, 1.4))

  await clearThisSite()
  await expect.soft.poll(seen, { message: 'its own zoom is gone, the saved one shows', timeout: 5000 }).toEqual(at(site, 1.2))
  await show(plain)
  expect.soft(await settled(site), 'the ordinary chat').toEqual(at(site, 1.2))
  await app.close()
  expect.soft(onDisk('"shared.localhost":1.2'), 'the ordinary zoom is still saved').toBe(true)
  await launch()
})

test("clearing a site takes its zoom along, in every chat, and no other site's", async () => {
  test.setTimeout(60_000)
  const [gone, stays] = ['gone.localhost', 'stays.localhost'].map((h) => siteUrl.replace('127.0.0.1', h) + 'x')
  const [plain, hidden] = [await responsiveChat(), await responsiveChat(true)]
  await show(hidden)
  await tool('browser_navigate', { url: gone })
  await settled(gone)
  for (let i = 0; i < 4; i++) await press('Zoom in')
  await expect.poll(seen).toEqual(at(gone, 1.4))
  await show(plain)
  for (const url of [stays, gone]) {
    await tool('browser_navigate', { url })
    await settled(url)
    await press('Zoom in')
    await press('Zoom in')
    await expect.poll(seen).toEqual(at(url, 1.2))
  }
  await clearThisSite()
  await expect.soft.poll(seen, { timeout: 5000 }).toEqual(at(gone, 1))
  await show(hidden)
  expect.soft(await settled(gone), 'the incognito chat').toEqual(at(gone, 1))
  await show(plain)
  await tool('browser_navigate', { url: stays })
  expect.soft(await settled(stays), 'the other site').toEqual(at(stays, 1.2))
  await app.close()
  await launch()
  await show(plain)
  await tool('browser_navigate', { url: gone })
  expect.soft(await settled(gone), 'after a restart').toEqual(at(gone, 1))
})
