import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, writeFileSync, rmSync, existsSync, readFileSync, readdirSync } from 'fs'
import { tmpdir } from 'os'
import { createServer, Server } from 'http'
import type { AddressInfo } from 'net'

/**
 * What is opened for a chat is seen. A closed tab's page is really gone, with the downloads that waited in it, and a pop-up without a link back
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

const home = '<!doctype html><title>Forms</title><h1>Forms</h1><input id="note">'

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
    // Never whole: it runs until somebody stops it.
    if (req.url?.endsWith('.slow')) {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': 9_000_000, 'content-disposition': 'attachment; filename="film.zip"' })
      return void res.write(Buffer.alloc(1_000_000, 1))
    }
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
  site?.closeAllConnections()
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
  // Asked again until it holds: the window has its title once its bar has loaded, just after the page exists.
  const at = () => app.evaluate(({ BrowserWindow, session }, u) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.getParentWindow())!
    const page = (win.contentView.children.at(-1) as Electron.WebContentsView).webContents
    return { own: page.getURL() === u, sameBrowser: page.session === session.fromPartition('persist:browser'), title: win.getTitle() }
  }, siteUrl + 'alone')
  await expect.poll(at).toEqual({ own: true, sameBrowser: true, title: new URL(siteUrl).host })
})

const strip = () => window.locator('.cbt-tab:visible')
/** A new tab in front, with something typed in it. */
async function typedTab(path: string): Promise<void> {
  await tool('browser_open_tab', { url: siteUrl + path })
  await expect.poll(() => js('location.pathname')).toBe('/' + path)
  await js(`(document.getElementById('note').value = 'typed in ${path}', 1)`)
}
/** What is typed in a page that is alive, asked of the page itself. */
const typed = (path: string): Promise<string[]> =>
  app.evaluate(
    ({ webContents }, u) =>
      Promise.all(
        webContents
          .getAllWebContents()
          .filter((w) => w.getURL() === u)
          .map((w) => w.executeJavaScript("document.getElementById('note').value") as Promise<string>)
      ),
    siteUrl + path
  )
const tabNumber = async (path: string): Promise<number> => {
  const line = (await tool('browser_tabs')).split('\n').find((l) => l.includes(siteUrl + path))!
  return Number(/\d+/.exec(line)![0])
}

async function reload(): Promise<void> {
  await window.reload()
  await window.waitForSelector('.sidebar', { timeout: 20_000 })
  await window.click('.sidebar-item:has-text("e2e-project")')
  await expect(strip().first()).toBeVisible({ timeout: 10_000 })
}
/** The chat's browser as new: its first tab alone. */
async function firstTabOnly(): Promise<void> {
  const id = `${wsId}::${chatId}`
  await window.evaluate((i) => {
    window.cove.browserDestroyWorkspace(i)
    localStorage.removeItem(`browserTabs:${i}`)
  }, id)
  await reload()
  await expect(strip()).toHaveCount(1)
  expect(await strip().first().getAttribute('data-tab-id')).toBe(id)
}

test('closing the first tab ends that page only: the others keep what was typed, also after a reload', async () => {
  await typedTab('two')
  await typedTab('three')
  await expect(strip()).toHaveCount(3)
  const first = window.locator('.cbt-tab:visible').first()
  expect(await first.getAttribute('data-tab-id')).toBe(`${wsId}::${chatId}`)
  await first.locator('.cbt-tab-x').evaluate((b: HTMLElement) => b.click())
  await expect(strip()).toHaveCount(2)
  await expect.poll(() => pages('')).toBe(0)
  await window.waitForTimeout(500)
  expect(await typed('two')).toEqual(['typed in two'])
  expect(await typed('three')).toEqual(['typed in three'])
  expect(await js("document.getElementById('note').value")).toBe('typed in three')
  await tool('browser_switch_tab', { index: await tabNumber('two') })
  expect(await js("document.getElementById('note').value")).toBe('typed in two')
  if (process.env.LIMIT_SHOTS) await window.screenshot({ path: join(process.env.LIMIT_SHOTS, 'first-tab-closed.png') })
  await reload()
  await expect(strip()).toHaveCount(2)
})

test('Close Other Tabs on a later tab leaves that one as it was', async () => {
  await firstTabOnly()
  await typedTab('three')
  await typedTab('four')
  await expect(strip()).toHaveCount(3)
  await strip().last().dispatchEvent('contextmenu', { clientX: 700, clientY: 60, bubbles: true })
  await window.getByText('Close Other Tabs').evaluate((b: HTMLElement) => b.click())
  await expect(strip()).toHaveCount(1)
  await expect.poll(() => pages('three')).toBe(0)
  await window.waitForTimeout(500)
  expect(await typed('four')).toEqual(['typed in four'])
  expect(await js("document.getElementById('note').value")).toBe('typed in four')
})

test('a download that runs on after its tab closed is shown in the tab that is left, and stopped there', async () => {
  await typedTab('five')
  await js("(() => { const a = document.createElement('a'); a.href = '/film.slow'; a.download = ''; a.click(); return 1 })()")
  await rows().getByText('Save', { exact: true }).evaluate((b: HTMLElement) => b.click())
  await expect(rows().getByText('Cancel')).toBeVisible()
  await tool('browser_close_tab')
  await expect(strip()).toHaveCount(1)
  await expect(rows()).toHaveCount(1)
  await expect(rows()).toContainText('film.zip')
  if (process.env.LIMIT_SHOTS) await window.screenshot({ path: join(process.env.LIMIT_SHOTS, 'runs-on-light.png') })
  expect(waiting()).toBe(1)
  await rows().getByText('Cancel').evaluate((b: HTMLElement) => b.click())
  await expect(rows()).toHaveCount(0)
  await expect.poll(waiting).toBe(0)
})

test('a deleted chat ends with all its tabs', async () => {
  await typedTab('six')
  expect((await pages('four')) + (await pages('six'))).toBe(2)
  await window.evaluate((id) => window.cove.browserDestroyWorkspace(id), `${wsId}::${chatId}`)
  await expect.poll(async () => (await pages('four')) + (await pages('six'))).toBe(0)
})

// --- With the first tab closed, the chat still has a browser (F1) ---

/** A picture in the project, and the address it has in a page. */
function picture(name: string): { path: string; url: string } {
  const path = join(projectDir, name)
  writeFileSync(path, '<svg xmlns="http://www.w3.org/2000/svg" width="90" height="90"><rect width="90" height="90" fill="teal"/></svg>')
  return { path, url: `file://${encodeURI(path)}` }
}
/** The addresses of the pages that are on screen: in the window, with a size, inside it. */
const onScreen = (): Promise<string[]> =>
  app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => !w.getParentWindow())!
    const { width, height } = win.getContentBounds()
    return win.contentView.children
      .filter((v) => {
        const b = v.getBounds()
        return b.width > 50 && b.height > 50 && b.x >= 0 && b.y >= 0 && b.x < width - 50 && b.y < height - 50
      })
      .map((v) => (v as Electron.WebContentsView).webContents?.getURL() ?? '')
      .filter((u) => /^(https?|file):/.test(u))
  })
const show = (id: string): Promise<string> => tool('app_open_chat', { chatId: id })
/** This chat's pages that are alive, in a tab or not. */
const alive = (): Promise<number> =>
  app.evaluate(
    ({ webContents }, u) => webContents.getAllWebContents().filter((w) => w.getURL().startsWith(u)).length,
    siteUrl
  )
const closeFirst = (): Promise<void> =>
  strip().first().locator('.cbt-tab-x').evaluate((b: HTMLElement) => b.click())

test('first tab closed: an opened file shows at once, after a reload, and after a visit to another chat', async () => {
  await firstTabOnly()
  await typedTab('seven')
  await typedTab('eight')
  await closeFirst()
  await expect(strip()).toHaveCount(2)
  const [a, b, c] = ['a.svg', 'b.svg', 'c.svg'].map(picture)

  await tool('open_file', { path: a.path })
  await expect.soft.poll(onScreen).toEqual([a.url])
  // Loaded once: another tab in front does not get it too, nor does a new one.
  expect.soft(await typed('seven')).toEqual(['typed in seven'])
  await tool('browser_switch_tab', { index: await tabNumber('seven') })
  await expect.poll(onScreen).toEqual([siteUrl + 'seven'])
  await window.waitForTimeout(400)
  expect(await typed('seven')).toEqual(['typed in seven'])
  await tool('browser_open_tab')
  await expect(strip()).toHaveCount(3)
  await window.waitForTimeout(600)
  expect(await onScreen()).toEqual([])
  await tool('browser_close_tab')
  await expect(strip()).toHaveCount(2)

  await reload()
  await tool('open_file', { path: b.path })
  await expect.soft.poll(onScreen).toEqual([b.url])

  const other = await window.evaluate((w) => window.cove.chatCreate(w), wsId)
  await show(other)
  await expect.poll(async () => (await onScreen()).includes(b.url)).toBe(false)
  // Opened while the chat is away, seen on coming back.
  await tool('open_file', { path: c.path })
  await show(chatId)
  await expect.soft.poll(onScreen).toEqual([c.url])
  for (const theme of ['light', 'dark'] as const) {
    if (!process.env.LIMIT_SHOTS) break
    await tool('app_set_setting', { setting: 'theme', value: theme })
    await window.waitForTimeout(500)
    await window.screenshot({ path: join(process.env.LIMIT_SHOTS, `file-first-tab-closed-${theme}.png`) })
  }
  await window.evaluate(([w, i]) => window.cove.browserDestroyWorkspace(`${w}::${i}`), [wsId, other])
})

test("first tab closed: the agent's page of a chat that is not on screen is in one of its tabs", async () => {
  await firstTabOnly()
  await typedTab('nine')
  await closeFirst()
  await expect(strip()).toHaveCount(1)
  const other = await window.evaluate((w) => window.cove.chatCreate(w), wsId)
  await show(other)
  await expect.poll(onScreen).toEqual([])
  expect(await tool('browser_navigate', { url: siteUrl + 'away' })).toContain('Now at')
  expect.soft(await alive()).toBe(1)
  await show(chatId)
  await expect.soft.poll(onScreen).toEqual([siteUrl + 'away'])
  await expect(strip()).toHaveCount(1)
  expect.soft(await js('location.pathname')).toBe('/away')

  // The same when this window has not shown the chat since it started.
  await show(other)
  await window.reload()
  await window.waitForSelector('.sidebar', { timeout: 20_000 })
  await show(other)
  await window.waitForTimeout(500)
  expect(await tool('browser_navigate', { url: siteUrl + 'again' })).toContain('Now at')
  await show(chatId)
  await expect.soft.poll(onScreen).toEqual([siteUrl + 'again'])
  expect.soft(await alive()).toBe(1)
})

test('a file opened while another tab is in front comes to the front', async () => {
  await firstTabOnly()
  await typedTab('ten')
  const d = picture('d.svg')
  await tool('open_file', { path: d.path })
  await expect.poll(onScreen).toEqual([d.url])
  expect(await typed('ten')).toEqual(['typed in ten'])
})

// --- A file opened just after the agent's page ---

/** The window with its pages in it (pages are native views, in no screenshot of the window), for _compose-layers.py. */
async function layers(name: string): Promise<void> {
  const base = (await window.screenshot()).toString('base64')
  const parts = await app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => !w.getParentWindow())!
    const { width, height } = win.getContentBounds()
    const out = [{ x: 0, y: 0, w: width, h: height, png: '' }]
    for (const v of win.contentView.children) {
      const b = v.getBounds()
      const wc = (v as Electron.WebContentsView).webContents
      if (b.width < 50 || !/^(https?|file):/.test(wc?.getURL() ?? '')) continue
      out.push({ x: b.x, y: b.y, w: b.width, h: b.height, png: (await wc.capturePage()).toPNG().toString('base64') })
    }
    return out
  })
  parts[0].png = base
  writeFileSync(join(process.env.LIMIT_SHOTS!, `${name}.json`), JSON.stringify(parts))
}

test("the first file opened in a new chat shows, also right after the agent's page", async () => {
  // As for a person who has the app in front: behind other apps a page waits for its load on purpose.
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows().find((w) => !w.getParentWindow())!.isFocused = () => true
  })
  chatId = await window.evaluate((w) => window.cove.chatCreate(w), wsId)
  await show(chatId)
  await tool('browser_navigate', { url: siteUrl + 'agent' })
  await expect.poll(onScreen).toEqual([siteUrl + 'agent'])
  const first = join(projectDir, 'plan.svg')
  writeFileSync(
    first,
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 260"><rect width="400" height="260" fill="#0f766e"/><text x="30" y="70" font-family="system-ui" font-size="30" fill="white">First file</text><circle cx="300" cy="170" r="56" fill="#fbbf24"/></svg>'
  )
  const url = `file://${encodeURI(first)}`
  await tool('open_file', { path: first })
  await expect.poll(onScreen, { timeout: 4000 }).toEqual([url])
  for (const theme of ['light', 'dark'] as const) {
    if (!process.env.LIMIT_SHOTS) break
    await tool('app_set_setting', { setting: 'theme', value: theme })
    await window.waitForTimeout(700)
    await layers(`first-file-${theme}`)
  }

  // A pane that only comes back where it was still gives way to the agent's page.
  const id = `${wsId}::${chatId}`
  await tool('browser_navigate', { url: siteUrl + 'later' })
  await window.evaluate(([i, u]) => window.cove.browserNavigate(i, u, true), [id, siteUrl + 'old'])
  await window.waitForTimeout(700)
  expect(await onScreen()).toEqual([siteUrl + 'later'])
  // An address somebody asked for does not.
  await window.evaluate(([i, u]) => window.cove.browserNavigate(i, u), [id, siteUrl + 'asked'])
  await expect.poll(onScreen).toEqual([siteUrl + 'asked'])
})

// --- The toolbar above an opened document ---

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
/** Which of the toolbar's parts a person can see and press: in the window, on top, not under the page. */
async function reachable(url: string): Promise<Record<string, boolean>> {
  const page = await app.evaluate(({ BrowserWindow }, u) => {
    const win = BrowserWindow.getAllWindows().find((w) => !w.getParentWindow())!
    return win.contentView.children.find((v) => (v as Electron.WebContentsView).webContents?.getURL() === u)?.getBounds() ?? null
  }, url)
  return window.evaluate((page) => {
    const bar = [...document.querySelectorAll<HTMLElement>('.browser-toolbar')].find((b) => b.checkVisibility() && b.offsetWidth > 0)
    const ok = (el: Element | null | undefined): boolean => {
      const r = el?.getBoundingClientRect()
      if (!el || !r || !r.width || !page) return false
      const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
      const under = r.right > page.x && r.x < page.x + page.width && r.bottom > page.y && r.y < page.y + page.height
      return !under && r.x >= 0 && r.right <= innerWidth && !!top && el.contains(top)
    }
    return {
      address: ok(bar?.querySelector('input.browser-address, .browser-address input')),
      back: ok(bar?.querySelector('[title="Back"]')),
      close: ok(bar?.querySelector('.browser-close-btn'))
    }
  }, page)
}
const ALL = { address: true, back: true, close: true }

test('a PDF or a picture leaves the address bar, Back and ✕ free, at every width; a site has its frame back after it', async () => {
  test.setTimeout(100_000)
  const size = (width: number): Promise<void> =>
    app.evaluate(({ BrowserWindow }, w) => {
      const win = BrowserWindow.getAllWindows().find((x) => !x.getParentWindow())!
      win.isFocused = () => true
      win.setContentSize(w, 800)
    }, width)
  await size(1280)
  chatId = await window.evaluate((w) => window.cove.chatCreate(w), wsId)
  await show(chatId)
  const files = { pdf: join(projectDir, 'report.pdf'), png: join(projectDir, 'photo.png'), svg: picture('drawing.svg').path }
  writeFileSync(files.pdf, pdf('Quarterly report'))
  writeFileSync(files.png, Buffer.from(await window.screenshot({ clip: { x: 0, y: 0, width: 300, height: 200 } })))
  // The first file this chat shows is a PDF, right after the agent's page.
  await tool('browser_navigate', { url: siteUrl + 'before' })
  for (const [kind, path] of Object.entries(files)) {
    const url = `file://${encodeURI(path)}`
    await tool('open_file', { path })
    await expect.soft.poll(onScreen, { message: `${kind} on screen` }).toEqual([url])
    // The agent's own "Stop" stands in the address for a few seconds after its page; that is not the page's doing.
    await expect(window.locator('[data-testid="browsing-indicator"]:visible')).toHaveCount(0, { timeout: 8000 })
    for (const width of [1280, 860, 1900]) {
      await size(width)
      await window.waitForTimeout(600)
      expect.soft(await reachable(url), `${kind} in a window of ${width}`).toEqual(ALL)
      const address = window.locator('.browser-toolbar:visible').locator('input.browser-address, .browser-address input')
      expect.soft((await address.boundingBox())!.width, `room for the address, ${width}`).toBeGreaterThan(75)
      if (!process.env.LIMIT_SHOTS || kind === 'svg') continue
      for (const theme of ['light', 'dark'] as const) {
        await tool('app_set_setting', { setting: 'theme', value: theme })
        await window.waitForTimeout(500)
        await layers(`toolbar-${process.env.SHOT_TAG ?? 'after'}-${kind}-${width}-${theme}`)
      }
    }
    await size(1280)
  }
  // Back works, and the picture before it still leaves the toolbar free.
  await window.locator('.browser-toolbar:visible [title="Back"]').evaluate((b: HTMLElement) => b.click())
  const png = `file://${encodeURI(files.png)}`
  await expect.poll(onScreen).toEqual([png])
  await expect.poll(() => reachable(png)).toEqual(ALL)
  // The chat left and come back to: the same.
  const other = await window.evaluate((w) => window.cove.chatCreate(w), wsId)
  await show(other)
  await expect.poll(onScreen).toEqual([])
  await show(chatId)
  await expect.poll(onScreen).toEqual([png])
  await expect.poll(() => reachable(png)).toEqual(ALL)
  // A site is shown in the frame of its screen size again, its bar above it.
  await expect(window.locator('.browser-toolbar.on-card:visible')).toHaveCount(0)
  await tool('browser_navigate', { url: siteUrl + 'site' })
  await expect(window.locator('.browser-toolbar.on-card:visible')).toHaveCount(1)
  await expect.poll(() => reachable(siteUrl + 'site'), { timeout: 9000 }).toEqual(ALL)
  await window.locator('.browser-toolbar:visible .browser-close-btn').evaluate((b: HTMLElement) => b.click())
  await expect.poll(onScreen).toEqual([])
})

test("a picture seen in a desktop or phone frame is its own size again when the chat is shown again; the person's own zoom stays", async () => {
  test.setTimeout(100_000)
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((x) => !x.getParentWindow())!
    win.isFocused = () => true
    win.setContentSize(1900, 800)
  })
  chatId = await window.evaluate((w) => window.cove.chatCreate(w), wsId)
  const other = await window.evaluate((w) => window.cove.chatCreate(w), wsId)
  await show(chatId)
  const path = join(projectDir, 'zoomed.png')
  writeFileSync(path, Buffer.from(await window.screenshot({ clip: { x: 0, y: 0, width: 300, height: 200 } })))
  const url = `file://${encodeURI(path)}`
  await tool('open_file', { path })
  await expect.poll(onScreen).toEqual([url])
  /** The page's real zoom, and what the toolbar says (nothing while a frame owns it). */
  const zoom = async (): Promise<{ page: number; says: string | null }> => ({
    page: await app.evaluate(({ BrowserWindow }, u) => {
      const win = BrowserWindow.getAllWindows().find((w) => !w.getParentWindow())!
      const view = win.contentView.children.find((v) => (v as Electron.WebContentsView).webContents?.getURL() === u)
      return Math.round(((view as Electron.WebContentsView | undefined)?.webContents.getZoomFactor() ?? 0) * 100) / 100
    }, url),
    says: await window.evaluate(
      () => [...document.querySelectorAll('.browser-zoom-level')].find((e) => e.checkVisibility())?.textContent ?? null
    )
  })
  const press = (title: string): Promise<void> =>
    window.locator(`.browser-toolbar:visible [title^="${title}"]`).evaluate((b: HTMLElement) => b.click())
  const leaveAndReturn = async (reload = false): Promise<void> => {
    await show(other)
    await expect.poll(onScreen).toEqual([])
    if (reload) {
      await window.reload()
      await window.waitForSelector('.sidebar', { timeout: 20_000 })
      await show(other)
      await window.waitForTimeout(500)
    }
    await show(chatId)
    await expect.poll(onScreen).toEqual([url])
    await window.waitForTimeout(700)
  }
  expect(await zoom()).toEqual({ page: 1, says: '100%' })

  for (const [size, reload] of [['Desktop', false], ['Mobile', false], ['Both', false], ['Desktop', true]] as const) {
    await press(size)
    await expect.poll(async () => (await zoom()).page).toBeLessThan(0.95)
    await leaveAndReturn(reload)
    expect.soft(await zoom(), `${size}, back${reload ? ' after the window loaded again' : ''}`).toEqual({ page: 1, says: '100%' })
    if (size !== 'Desktop' || reload || !process.env.LIMIT_SHOTS) continue
    for (const theme of ['light', 'dark'] as const) {
      await tool('app_set_setting', { setting: 'theme', value: theme })
      await window.waitForTimeout(500)
      await layers(`zoom-${process.env.SHOT_TAG ?? 'after'}-${theme}`)
    }
  }

  // What the person zoomed to is theirs, and the toolbar says it.
  await press('Reset zoom')
  await press('Zoom in')
  await press('Zoom in')
  await expect.poll(zoom).toEqual({ page: 1.2, says: '120%' })
  await leaveAndReturn()
  expect.soft(await zoom(), 'own zoom, back').toEqual({ page: 1.2, says: '120%' })
  await leaveAndReturn(true)
  expect.soft(await zoom(), 'own zoom, back after the window loaded again').toEqual({ page: 1.2, says: '120%' })
  await press('Reset zoom')
  await expect.poll(zoom).toEqual({ page: 1, says: '100%' })
})
