import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test'
import { execFileSync } from 'child_process'
import { join } from 'path'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { createServer, Server } from 'http'
import type { AddressInfo } from 'net'

/**
 * The browser's history and bookmarks in the real app, on a made-up year of history. Driven by the app's own
 * commands (what its menus send, the agent's tools): what a person presses in the panel is NOT covered here.
 * The store's rules: main/browser-library.test.ts. Local pages only. LIBRARY_SHOTS=<dir>: pictures, light and dark.
 */
const SHOTS = process.env.LIBRARY_SHOTS
let app: ElectronApplication
let window: Page
let dataDir: string
let projectDir: string
let site: Server
let base = ''
let mcpUrl = ''
let wsId = ''
let chatId = ''

async function rpc(method: string, params: object, chat = chatId, ws = wsId): Promise<string> {
  const r = await fetch(`${mcpUrl}?ws=${encodeURIComponent(ws)}&chat=${encodeURIComponent(chat)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
  })
  return r.text()
}
const tool = (name: string, args: object = {}, chat = chatId, ws = wsId): Promise<string> =>
  rpc('tools/call', { name, arguments: args }, chat, ws)

test.describe.configure({ mode: 'serial', timeout: 40_000 })

const SITES: [string, string[]][] = [
  ['www.garden-almanac.test', ['Sowing calendar for a cool spring', 'How deep to plant garlic', 'Pruning roses in winter', 'Moon phases and seedlings']],
  ['docs.tidepool.test', ['Tidepool docs: Getting started', 'Tidepool docs: Webhooks and retries, with every error code explained in full', 'Tidepool docs: Rate limits']],
  ['news.harbour.test', ['Harbour Daily', 'Ferry timetable changes from Monday', 'The bridge opens again after two years of repairs']],
  ['maps.fernweh.test', ['Night trains across Europe', 'Fernweh: Lisbon in three days']],
  ['shop.kettle-and-co.test', ['Kettle & Co: Basket', 'Enamel kettle, 1.5 l, dark green', 'Order confirmation']],
  ['mail.paperboat.test', ['Paperboat Mail: Inbox', 'Paperboat Mail: Invoices 2026']],
  ['a-really-long-subdomain-for-testing.internal.preview.lighthouse.test', ['Lighthouse preview build 4821']]
]
/** Twelve months and more, 1,600 visits, the newest an hour and a half old. */
function seed(file: string): void {
  const q = (s: string): string => `'${s.replace(/'/g, "''")}'`
  const now = Date.now()
  const sql = [
    'CREATE TABLE history (url TEXT PRIMARY KEY, title TEXT, visitCount INTEGER NOT NULL DEFAULT 1, lastVisit INTEGER NOT NULL);',
    'CREATE TABLE history_visits (id INTEGER PRIMARY KEY, url TEXT NOT NULL, at INTEGER NOT NULL);',
    'BEGIN;'
  ]
  const pages = new Map<string, { title: string; n: number; last: number }>()
  for (let i = 1600; i > 0; i--) {
    const at = now - 5_400_000 - Math.floor((i / 1600) ** 1.6 * 400 * 86_400_000)
    const [host, titles] = SITES[(i * 7 + (i >> 3)) % SITES.length]
    const t = (i * 5 + (i >> 4)) % titles.length
    const url = `https://${host}/${t}${i % 3 ? '' : `/${i}`}`
    pages.set(url, { title: titles[t], n: (pages.get(url)?.n ?? 0) + 1, last: at })
    sql.push(`INSERT INTO history_visits (url, at) VALUES (${q(url)}, ${at});`)
  }
  for (const [url, p] of pages) sql.push(`INSERT INTO history VALUES (${q(url)}, ${q(p.title)}, ${p.n}, ${p.last});`)
  execFileSync('/usr/bin/sqlite3', [file], { input: [...sql, 'COMMIT;'].join('\n') })
}

test.beforeAll(async () => {
  site = createServer((q, r) => {
    r.writeHead(200, { 'content-type': 'text/html' })
    const name = decodeURIComponent((q.url ?? '/').slice(1)) || 'Garden shop'
    r.end(`<!doctype html><meta charset="utf-8"><title>${name}</title><body style="margin:0;padding:40px;font:16px/1.6 -apple-system,sans-serif;color:#223;background:#fff"><h1>${name}</h1><p>Tomatoes like sun. Water tomatoes in the morning.</p>`)
  })
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()))
  base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`
  dataDir = mkdtempSync(join(tmpdir(), 'cove-library-data-'))
  projectDir = mkdtempSync(join(tmpdir(), 'cove-library-proj-'))
  writeFileSync(join(projectDir, 'README.md'), '# e2e\n')
  seed(join(dataDir, 'cove.db'))
  const urlFile = join(dataDir, 'mcp-url.txt')
  app = await electron.launch({
    // Playwright holds every page at light otherwise.
    colorScheme: null,
    args: ['--use-mock-keychain', '--password-store=basic', join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: dataDir,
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
  ;[wsId, chatId] = await window.evaluate(async () => {
    const tree = await window.cove.storeTree()
    const ws = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!
    return [ws.id, await window.cove.chatCreate(ws.id)]
  })
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]
    w.setContentSize(1500, 900)
    // In front, as far as the app knows: in a window left behind, pages are taken out (focus guard).
    w.isFocused = () => true
  })
  window.setDefaultTimeout(8000)
  await showChat(chatId)
})

test.afterEach(async ({}, info) => {
  if (info.status !== info.expectedStatus) await window.screenshot({ path: info.outputPath('window.png') }).catch(() => {})
})

test.afterAll(async () => {
  await app?.close()
  site?.close()
  for (const d of [dataDir, projectDir]) rmSync(d, { recursive: true, force: true })
})

/** By the app's own tools, as when a person asks for it. */
async function showChat(id: string, project = 'e2e-project'): Promise<void> {
  await tool('app_open_chat', { chatId: id })
  await tool('app_open_view', { view: 'browser', project })
  await expect(window.locator('.browser-host:visible')).toHaveAttribute('data-pane-id', new RegExp(id))
}
async function go(path: string, chat = chatId): Promise<void> {
  expect(await tool('browser_navigate', { url: base + path }, chat)).toContain('Now at')
  await expect(window.locator('.browser-address:visible')).toHaveValue(base + path)
}
const send = (event: string, detail?: object): Promise<void> =>
  window.evaluate(([e, d]) => void window.dispatchEvent(new CustomEvent(e as string, { detail: d, cancelable: true })), [event, detail] as const)
const pane = (): Promise<string> => window.locator('.browser-host:visible').getAttribute('data-pane-id').then((id) => id!)

async function shot(name: string): Promise<void> {
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  for (const theme of ['light', 'dark']) {
    await tool('app_set_setting', { setting: 'theme', value: theme })
    await window.waitForTimeout(500)
    const size = await window.evaluate(() => ({ w: innerWidth, h: innerHeight }))
    const win = (await window.screenshot()).toString('base64')
    const pages = await app.evaluate(async ({ BrowserWindow }) => {
      const out: { x: number; y: number; w: number; h: number; png: string }[] = []
      for (const v of BrowserWindow.getAllWindows()[0].contentView.children as Electron.WebContentsView[]) {
        if (!v.webContents || !v.getVisible()) continue
        const b = v.getBounds()
        out.push({ x: b.x, y: b.y, w: b.width, h: b.height, png: (await v.webContents.capturePage()).toPNG().toString('base64') })
      }
      return out
    })
    const json = join(SHOTS, `${name}-${theme}.json`)
    writeFileSync(json, JSON.stringify([{ x: 0, y: 0, ...size, png: win }, ...pages]))
    execFileSync('python3', [join(__dirname, '..', 'scripts', '_compose-layers.py'), json, join(SHOTS, `${name}-${theme}.png`)])
    rmSync(json)
  }
}

const panel = () => window.locator('[data-testid="browser-library"]')
const historyRows = () => panel().locator('[data-testid="history-list"] .blib-row')
const markRows = () => panel().locator('[data-testid="bookmark-list"] .blib-row')
const card = () => window.locator('.star-card')
/** Not there while the agent's Stop is in the bar; these tests navigate as the agent. */
const star = () => window.locator('.browser-star:visible')
const visits = (q = '') => window.evaluate((x) => window.cove.libraryVisits(x), q)
const marks = () => window.evaluate(() => window.cove.libraryBookmarks())
const size = async (w: number, h: number): Promise<void> => {
  await app.evaluate(({ BrowserWindow }, s) => BrowserWindow.getAllWindows()[0].setContentSize(s[0], s[1]), [w, h])
  await window.waitForTimeout(500)
}

test('a visited page is written down once, with its own title, and a chat shown again adds nothing', async () => {
  await go('/')
  await go('/Tomato%20beds')
  const mine = async (): Promise<string[]> => (await visits(base)).map((v) => v.title)
  await expect.poll(mine).toEqual(['Tomato beds', 'Garden shop'])
  await window.reload()
  await window.waitForSelector('.sidebar', { timeout: 20_000 })
  await showChat(chatId)
  await window.waitForTimeout(800)
  expect(await mine()).toEqual(['Tomato beds', 'Garden shop'])
})

test('the history panel: by day, down to the oldest of a long one', async () => {
  await send('cove:menu-browser-history')
  await expect(historyRows().first()).toContainText('Tomato beds')
  await expect(panel().locator('h3').first()).toContainText('Today')
  await expect(panel().locator('.blib-search')).toBeFocused()
  await shot('history')
  await expect
    .poll(
      async () => {
        await panel().locator('.blib-list').evaluate((el) => el.scrollTo(0, el.scrollHeight))
        return (await visits('')).length && (await historyRows().count())
      },
      { timeout: 15_000, intervals: [60] }
    )
    .toBeGreaterThan(1200)
  // More than a year back: that day says its year.
  await expect(panel().locator('h3').last()).toContainText(/20\d\d/)
  await panel().locator('.blib-list').evaluate((el) => el.scrollTo(0, 5000))
  await shot('history-older')
  // The same command puts it away.
  await send('cove:menu-browser-history')
  await expect(panel()).toHaveCount(0)
})

test('removing a page and clearing a time: the open page’s new title does not bring it back', async () => {
  const [tomato] = await visits('Tomato beds')
  const older = (await visits('kettle')).length
  await window.evaluate((v) => window.cove.libraryRemoveVisit(v.url, v.at), tomato)
  expect(await visits('Tomato beds')).toEqual([])
  expect(await window.evaluate(() => window.cove.libraryCount('hour'))).toBe(1)
  await window.evaluate(() => window.cove.libraryClear('hour'))
  await tool('browser_evaluate', { expression: "document.title = '(1) Tomato beds'" })
  await window.waitForTimeout(600)
  expect(await visits(base)).toEqual([])
  expect((await visits('kettle')).length).toBe(older)
})

test('the bookmark command keeps the page and shows its card; the star says so', async () => {
  await go('/Greenhouse%20plans')
  await expect(star()).not.toHaveClass(/ on/)
  await send('cove:menu-bookmark-page')
  await expect(card()).toContainText('Bookmarked')
  await expect(card().getByLabel('Name')).toHaveValue('Greenhouse plans')
  await expect(star()).toHaveClass(/ on/)
  await shot('star-card')
  expect((await marks()).bookmarks).toMatchObject([{ title: 'Greenhouse plans', url: base + '/Greenhouse%20plans' }])
  // Another page: the card of the last one goes.
  await go('/')
  await expect(card()).toHaveCount(0)
  await expect(star()).not.toHaveClass(/ on/)
  expect(await window.evaluate(() => window.cove.bookmarkSearch('greenh'))).toHaveLength(1)
})

test('the bookmarks panel: folders, and one that is still empty', async () => {
  await window.evaluate(async () => {
    const add = (url: string, title: string, folderId: string | null): Promise<unknown> =>
      window.cove.bookmarkSave({ url, title, folderId }, null)
    const f = (await window.cove.bookmarkFolderSave('Reading for the winter'))!
    await add('https://docs.tidepool.test/1', 'Tidepool docs: Webhooks and retries, with every error code explained in full', f.id)
    await add('https://maps.fernweh.test/0', 'Night trains across Europe', f.id)
    await add('https://mail.paperboat.test/1', 'Paperboat Mail: Invoices 2026', null)
    await window.cove.bookmarkFolderSave('Garden')
  })
  await send('cove:menu-browser-bookmarks')
  await expect(markRows()).toHaveCount(4)
  await expect(panel().getByRole('region', { name: 'Garden' })).toContainText('Empty')
  await shot('bookmarks')
  await send('cove:menu-browser-bookmarks')
  await expect(panel()).toHaveCount(0)
})

test('narrow: the address keeps its room, the card and the panel fit', async () => {
  await go('/Compost')
  for (const w of [1100, 820]) {
    await size(w, 700)
    await expect(star()).toHaveCount(0)
    await expect(window.locator('.browser-library-btn:visible')).toHaveCount(0)
    await expect(window.locator('.browser-lock:visible')).toHaveCount(1)
    expect((await window.locator('.browser-address:visible').boundingBox())!.width).toBeGreaterThan(w === 820 ? 40 : 75)
    await send('cove:menu-bookmark-page')
    await expect(card()).toBeVisible()
    const fits = await window.evaluate(() => {
      const c = document.querySelector('.star-card')!.getBoundingClientRect()
      const p = [...document.querySelectorAll('.browser-pane')].find((x) => x.getClientRects().length)!.getBoundingClientRect()
      return c.left >= p.left && c.right <= p.right && c.width > 120
    })
    expect(fits, `the card at ${w}`).toBe(true)
    await shot(`narrow-card-${w}`)
    await go(w === 1100 ? '/Mulch' : '/')
    await expect(card()).toHaveCount(0)
  }
  await size(560, 640)
  for (const v of ['history', 'bookmarks']) {
    await send(`cove:menu-browser-${v}`)
    await expect(panel().locator('.blib-row').first()).toBeVisible()
    expect(await panel().evaluate((el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth)).toBe(true)
    await shot(`narrow-${v}`)
  }
  await send('cove:menu-browser-bookmarks')
  await expect(panel()).toHaveCount(0)
  await size(1500, 900)
})

test('an agent has no tool for either, and the open panel is out of its reach', async () => {
  const all = await rpc('tools/list', {})
  expect(all).toContain('browser_navigate')
  expect(all).not.toMatch(/bookmark|browsing history|visited pages/i)
  expect(await tool('browser_evaluate', { expression: 'typeof window.cove' })).toContain('undefined')
  await send('cove:menu-browser-bookmarks')
  await expect(panel()).toBeVisible()
  const covered = await window.evaluate(() => {
    const r = document.querySelector('[data-testid="browser-library"]')!.getBoundingClientRect()
    type Box = { x: number; y: number; w: number; h: number }
    const { regions } = (window as unknown as { __agentGuard: () => { regions: Box[] } }).__agentGuard()
    return regions.some((x) => x.x === r.x && x.y === r.y && x.w === r.width && x.h === r.height)
  })
  expect(covered).toBe(true)
  await send('cove:menu-browser-bookmarks')
})

test('an incognito chat writes to neither, and its pages are never offered', async () => {
  const secret = await window.evaluate((w) => window.cove.chatCreate(w, undefined, true), wsId)
  await window.reload()
  await window.waitForSelector('.sidebar', { timeout: 20_000 })
  await showChat(secret)
  await go('/Secret%20garden', secret)
  await expect(star()).toHaveAttribute('title', /Incognito/)
  await tool('browser_evaluate', { expression: "document.title = 'Secret title'" }, secret)
  await send('cove:menu-bookmark-page')
  await expect(card()).toContainText('This chat is incognito')
  await shot('incognito-card')
  const id = await pane()
  expect(await window.evaluate(([p, u]) => window.cove.bookmarkSave({ url: u, title: 'Secret' }, p), [id, base + '/Secret%20garden'])).toMatchObject({ ok: false })
  await go('/', secret)
  await send('cove:menu-browser-history')
  await expect(panel()).toContainText('Incognito: pages you open in this chat are not saved here.')
  await expect(panel().getByRole('button', { name: 'Bookmark', exact: true })).toHaveCount(0)
  await shot('incognito-history')
  await send('cove:menu-browser-history')
  const offered = await window.evaluate(async () => [
    await window.cove.libraryVisits('secret'),
    await window.cove.historySearch('secret'),
    await window.cove.bookmarkSearch('secret')
  ])
  expect(offered).toEqual([[], [], []])
})

test('an incognito chat in Chats: its agent works in the Computer’s tabs, and nothing from them is written down', async () => {
  const [home, open, secret] = await window.evaluate(async () => {
    const ws = (await window.cove.desktopChatHome())!.workspaceId
    return [ws, await window.cove.chatCreate(ws), await window.cove.chatCreate(ws, undefined, true)]
  })
  await window.reload()
  await window.waitForSelector('.sidebar', { timeout: 20_000 })
  await tool('app_open_view', { view: 'computer' })
  await window.waitForTimeout(800)
  const at = async (path: string): Promise<void> =>
    void (await expect
      .poll(() => window.evaluate(() => [...document.querySelectorAll<HTMLInputElement>('.dbrowser-pane.on .browser-address')].map((i) => i.value)))
      .toEqual([base + path]))
  // An ordinary chat's is: the tab is known. (The first one only opens the Browser app: its tab is not up in time.)
  await tool('computer_browser_open', { url: base + '/' }, open, home)
  await window.waitForTimeout(1000)
  await tool('computer_browser_open', { url: base + '/Plain%20tab' }, open, home)
  await at('/Plain%20tab')
  await expect.poll(async () => (await visits('Plain%20tab')).length).toBe(1)
  // In a tab of its own from the first page on, and in that tab afterwards.
  await tool('computer_browser_open', { url: base + '/Hush%20one', newTab: true }, secret, home)
  await at('/Hush%20one')
  await tool('browser_navigate', { url: base + '/Hush%20two' }, secret, home)
  await at('/Hush%20two')
  await tool('computer_browser_open', { url: base + '/Hush%20three' }, secret, home)
  await at('/Hush%20three')
  await window.waitForTimeout(600)
  expect(await visits('Hush')).toEqual([])
  // Also after a start: the tab is still there.
  await window.reload()
  await window.waitForSelector('.sidebar', { timeout: 20_000 })
  const tabs = await window.evaluate(() => (JSON.parse(localStorage.getItem('cove.desktopTabs')!) as { id: string }[]).map((t) => t.id))
  const may = (): Promise<boolean[]> => window.evaluate((ids) => Promise.all(ids.map((id) => window.cove.libraryMayKeep(id))), tabs)
  await tool('app_open_view', { view: 'computer' })
  await expect.poll(may).toEqual([true, false])
  // The person's own tab, in front after the start: once its agent works there, that one is not either.
  await at('/Plain%20tab')
  await tool('browser_navigate', { url: base + '/Hush%20four' }, secret, home)
  await at('/Hush%20four')
  await window.waitForTimeout(600)
  expect(await visits('Hush')).toEqual([])
  expect(await may()).toEqual([false, false])
  // The window writes its own copies of settings back at the next start: not of this one, or this tab were forgotten.
  for (const start of ['second', 'third']) {
    await window.reload()
    await window.waitForSelector('.sidebar', { timeout: 20_000 })
    await tool('app_open_view', { view: 'computer' })
    await at('/Hush%20four')
    expect(await may(), `${start} start`).toEqual([false, false])
  }
  await window.evaluate(([id, u]) => window.cove.browserNavigate(id, u), [tabs[0], base + '/Hush%20five'])
  await at('/Hush%20five')
  await window.waitForTimeout(600)
  expect(await visits('Hush')).toEqual([])
  // Closed tabs are not kept.
  await window.locator('.dbrowser-tab-x').first().evaluate((el: HTMLElement) => el.click())
  await expect(window.locator('.dbrowser-tab')).toHaveCount(1)
  const stored = (): string =>
    execFileSync('/usr/bin/sqlite3', ['-readonly', join(dataDir, 'cove.db'), "SELECT value FROM kv WHERE key = 'browser.privateTabs'"], { encoding: 'utf8' }).trim()
  await expect.poll(stored).toBe(JSON.stringify([tabs[1]]))
})

test('an incognito chat’s page does not become the address its project opens with', async () => {
  const [ws, open, secret] = await window.evaluate(async () => {
    await window.cove.createBrowserWorkspace((await window.cove.storeTree())[0].id, 'webproj')
    const w = (await window.cove.storeTree()).flatMap((x) => x.workspaces).find((x) => x.name === 'webproj')!.id
    return [w, await window.cove.chatCreate(w), await window.cove.chatCreate(w, undefined, true)]
  })
  await window.reload()
  await window.waitForSelector('.sidebar', { timeout: 20_000 })
  const kept = (): Promise<string | null> =>
    window.evaluate(async (w) => (await window.cove.storeTree()).flatMap((x) => x.workspaces).find((x) => x.id === w)!.browserUrl, ws)
  await showChat(secret, 'webproj')
  await tool('browser_navigate', { url: base + '/Veiled' }, secret, ws)
  await window.waitForTimeout(1600)
  expect(await kept()).toBeNull()
  // The main process refuses it too, whoever asks.
  for (const from of [`${ws}::${secret}`, undefined])
    await window.evaluate(([w, u, p]) => window.cove.updateWorkspace(w!, { browserUrl: u! }, p), [ws, base + '/Veiled', from])
  expect(await kept()).toBeNull()
  await showChat(open, 'webproj')
  await tool('browser_navigate', { url: base + '/Seen' }, open, ws)
  await expect.poll(kept).toBe(base + '/Seen')
  expect(await visits('Veiled')).toEqual([])
})

test('a page that does not load is no visit, and does not rename the page', async () => {
  await showChat(chatId)
  await go('/Pond')
  await expect.poll(async () => (await visits('Pond')).length).toBe(1)
  const dead = createServer((_q, r) => void r.destroy())
  await new Promise<void>((r) => dead.listen(0, '127.0.0.1', () => r()))
  const url = `http://127.0.0.1:${(dead.address() as AddressInfo).port}/Nowhere`
  await tool('browser_navigate', { url })
  await expect(window.locator('.browser-address:visible')).toHaveValue(url)
  await window.waitForTimeout(500)
  dead.close()
  expect(await visits('Nowhere')).toEqual([])
  expect((await visits('')).filter((v) => /Couldn.t load/.test(v.title))).toEqual([])
})

test('a new tab shows the person their pages, an agent none, and a cleared one leaves it at once', async () => {
  await showChat(chatId)
  await tool('browser_open_tab', {})
  await window.waitForTimeout(800)
  const everything = async (): Promise<string> =>
    (await tool('browser_read_page')) +
    (await tool('browser_evaluate', { expression: 'document.documentElement.outerHTML + location.href' })) +
    (await tool('browser_tabs'))
  const read = await everything()
  expect(read).toContain('New tab')
  expect(read).not.toMatch(/garden-almanac|tidepool|harbour|fernweh|kettle|paperboat|lighthouse/)
  const page = window.locator('[data-testid="new-tab"]:visible')
  await expect(page.locator('button')).toHaveCount(6)
  await shot('new-tab')
  const covered = (sel: string): Promise<boolean> =>
    window.evaluate((s) => {
      const r = [...document.querySelectorAll(s)].find((x) => x.getClientRects().length)!.getBoundingClientRect()
      type Box = { x: number; y: number; w: number; h: number }
      return (window as unknown as { __agentGuard: () => { regions: Box[] } }).__agentGuard().regions.some((x) => x.x === r.x && x.y === r.y && x.w === r.width)
    }, sel)
  expect(await covered('[data-testid="new-tab"]')).toBe(true)
  // It follows the pane.
  await size(1200, 760)
  const [a, b] = [(await page.boundingBox())!, (await window.locator('.browser-sim-frame:visible').first().boundingBox())!]
  expect([a.x, a.y, a.width, a.height].map(Math.round)).toEqual([b.x, b.y, b.width, b.height].map(Math.round))
  await shot('new-tab-narrow')
  await size(1500, 900)
  await window.evaluate(() => window.cove.libraryClear('all'))
  await expect(page).toHaveCount(0)
  expect(await everything()).not.toMatch(/garden-almanac|tidepool|harbour|fernweh|kettle|paperboat|lighthouse/)
  // A page opened from here is shown as ever.
  await go('/Orchard')
  await tool('browser_open_tab', {})
  await expect(page.locator('button')).toHaveCount(1)
  await go('/Orchard')
  await expect(page).toHaveCount(0)
})

test('the quick search rows and what the address bar offers are out of an agent’s reach', async () => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('menu:command-palette'))
  await expect(window.locator('.cmdk-item').first()).toBeVisible()
  const marked = await window.evaluate(() => [...document.querySelectorAll('.cmdk-item[data-agent-off]')].map((e) => e.textContent))
  expect(marked.join()).toMatch(/Browser history.*Bookmarks/)
})
