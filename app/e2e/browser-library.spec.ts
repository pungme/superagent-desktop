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
  expect(await card().getAttribute('data-agent-unseen')).toBe('')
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
  // Its new tab is the bare one, and its address bar offers nothing kept elsewhere.
  expect((await window.evaluate(() => window.cove.historySearch('kettle'))).length).toBeGreaterThan(0)
  await tool('browser_open_tab', {}, secret)
  await expect.poll(() => tool('browser_read_page', {}, secret)).toContain('New tab')
  await window.waitForTimeout(500)
  await expect(window.locator('[data-testid="new-tab"]:visible')).toHaveCount(0)
  await window.locator('.browser-address:visible').fill('kettle')
  await expect(window.locator('.omnibox-item:visible')).toHaveCount(1)
  await window.locator('.browser-address:visible').fill('')
  await window.locator('.browser-address:visible').blur()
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

test('an incognito chat in Chats writes nothing down, and a private tab of the Computer stays private over every start', async () => {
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
  // The incognito chat's agent has a page of its own; the Computer's tab stays where it was.
  await tool('browser_navigate', { url: base + '/Hush%20one' }, secret, home)
  await window.waitForTimeout(600)
  await at('/Plain%20tab')
  expect(await visits('Hush')).toEqual([])
  // A second net under that: tabs marked as private, one before a start and one after it.
  await tool('computer_browser_open', { url: base + '/Plain%20two', newTab: true }, open, home)
  await at('/Plain%20two')
  const tabs = await window.evaluate(() => (JSON.parse(localStorage.getItem('cove.desktopTabs')!) as { id: string }[]).map((t) => t.id))
  const may = (): Promise<boolean[]> => window.evaluate((ids) => Promise.all(ids.map((id) => window.cove.libraryMayKeep(id))), tabs)
  await window.evaluate((id) => window.cove.libraryPrivateTab(id), tabs[1])
  await expect.poll(may).toEqual([true, false])
  await window.reload()
  await window.waitForSelector('.sidebar', { timeout: 20_000 })
  await tool('app_open_view', { view: 'computer' })
  await at('/Plain%20tab')
  await window.evaluate((id) => window.cove.libraryPrivateTab(id), tabs[0])
  await expect.poll(may).toEqual([false, false])
  // The window writes its own copies of settings back at the next start: not of this one, or this tab were forgotten.
  for (const start of ['second', 'third']) {
    await window.reload()
    await window.waitForSelector('.sidebar', { timeout: 20_000 })
    await tool('app_open_view', { view: 'computer' })
    await at('/Plain%20tab')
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

test('suggestions of one site can be told apart, in a narrow bar too, and the list stays inside it', async () => {
  await showChat(chatId)
  await go('/Tomato%20beds')
  const look = async (): Promise<{ rows: string[]; list: number[]; bar: number[]; field: number }> => {
    const bar = window.locator('.browser-address:visible')
    await bar.fill('docs')
    await expect(window.locator('.omnibox-item:visible')).toHaveCount(7)
    return window.evaluate(() => {
      const box = (e: Element): number[] => ((r) => [r.left, r.right])(e.getBoundingClientRect())
      const list = [...document.querySelectorAll('.omnibox-suggest')].find((e) => e.getClientRects().length)!
      /** What of it is drawn: all of its words, or as many as its box has room for. */
      const seen = (e: Element | null): string => {
        if (!e) return ''
        const [r, t] = [e.getBoundingClientRect(), document.createRange()]
        t.selectNodeContents(e)
        const all = t.getBoundingClientRect().width
        return all <= r.width + 1 ? e.textContent! : e.textContent!.slice(0, Math.max(0, Math.floor((r.width / all) * e.textContent!.length) - 1))
      }
      return {
        rows: [...list.querySelectorAll('.omnibox-item')].map((r) => ['.omnibox-label', '.omnibox-sub > span', '.omnibox-sub > bdi'].map((s) => seen(r.querySelector(s))).join(' | ')),
        list: box(list),
        bar: box(list.closest('.browser-toolbar')!),
        field: list.parentElement!.getBoundingClientRect().width
      }
    })
  }
  const check = async (name: string): Promise<void> => {
    const l = await look()
    if (SHOTS) console.log(name, JSON.stringify(l))
    expect(new Set(l.rows).size, l.rows.join('\n')).toBe(l.rows.length)
    await expect(window.locator('.pane-dock:visible')).toHaveCount(0)
    expect(l.list[0]).toBeGreaterThanOrEqual(l.bar[0])
    expect(l.list[1]).toBeLessThanOrEqual(l.bar[1])
    await shot(`suggestions-${name}`)
    await window.locator('.browser-address:visible').blur()
  }
  await check('usual')
  await size(1150, 800)
  await check('narrow')
  await size(1900, 900)
  await check('wide')
  await size(1500, 900)
})

test('the address bar completes from history for the person, and is off limits to an agent while it does', async () => {
  await showChat(chatId)
  await go('/Tomato%20beds')
  const bar = window.locator('.browser-address:visible')
  // Refused (not read, typed in or clicked) and covered in a picture.
  const held = (): Promise<boolean[]> =>
    bar.evaluate((el) => {
      const r = el.getBoundingClientRect()
      const g = (window as unknown as { __agentGuard: () => { regions: { x: number; y: number; w: number }[]; focusIn: boolean } }).__agentGuard()
      return [g.regions.some((x) => x.x === r.x && x.y === r.y && x.w === r.width), g.focusIn, el.hasAttribute('data-agent-unseen')]
    })
  expect(await held()).toEqual([false, false, false])
  await bar.fill('docs')
  await expect(bar).toHaveValue('docs.tidepool.test')
  expect(await held()).toEqual([true, true, true])
  await shot('address-completed')
  // Nothing kept is offered: an ordinary field again.
  await bar.fill('zzqqxx')
  await expect.poll(held).toEqual([false, false, false])
  await bar.fill('docs')
  await expect(bar).toHaveValue('docs.tidepool.test')
  await bar.blur()
  await expect(bar).toHaveValue(base + '/Tomato%20beds')
  await expect.poll(held).toEqual([false, false, false])
})

test('the new tab is drawn at normal size in every frame setting and pane width', async () => {
  const page = window.locator('[data-testid="new-tab"]:visible')
  type Look = { box: number[]; host: number[]; fonts: number[]; rows: number[]; cut: number; spill: boolean; scrolls: boolean }
  const look = (): Promise<Look> =>
    window.evaluate(() => {
      const seen = (sel: string): HTMLElement => [...document.querySelectorAll<HTMLElement>(sel)].find((x) => x.getClientRects().length)!
      const rect = (e: Element): number[] => (({ x, y, width, height }) => [x, y, width, height].map(Math.round))(e.getBoundingClientRect())
      const el = seen('[data-testid="new-tab"]')
      const titles = [...el.querySelectorAll<HTMLElement>('.newtab-title')]
      // As drawn: the font times whatever scales the row.
      const drawn = (e: HTMLElement): number => (parseFloat(getComputedStyle(e).fontSize) * e.getBoundingClientRect().height) / e.offsetHeight
      const texts = [...titles, ...el.querySelectorAll<HTMLElement>('.newtab-host')]
      const inside = el.getBoundingClientRect()
      return {
        box: rect(el),
        host: rect(seen('.browser-host')),
        fonts: texts.map((e) => Math.round(drawn(e) * 10) / 10),
        rows: [...el.querySelectorAll('button')].map((b) => Math.round(b.getBoundingClientRect().height)),
        cut: texts.filter((e) => e.scrollWidth > e.clientWidth && getComputedStyle(e).textOverflow === 'ellipsis').length,
        spill: el.scrollWidth > el.clientWidth || texts.some((e) => e.getBoundingClientRect().right > inside.right || e.clientWidth < 40),
        scrolls: el.scrollHeight > el.clientHeight
      }
    })
  const normal = async (what: string): Promise<Look> => {
    await expect(page.locator('button')).toHaveCount(6)
    // Fills the pane but for the strip its rounded bottom takes.
    await expect.poll(async () => (({ box, host }) => [box[0] - host[0], box[1] - host[1], box[2] - host[2]])(await look()), { message: what }).toEqual([0, 0, 0])
    const l = await look()
    expect(l.host[3] - l.box[3], what).toBeLessThan(20)
    expect(Math.min(...l.fonts), what).toBeGreaterThanOrEqual(12)
    expect(Math.min(...l.rows), what).toBeGreaterThanOrEqual(36)
    expect(l.spill, what).toBe(false)
    // "Type a URL in the bar above": there is room to.
    expect((await window.locator('.browser-address:visible').boundingBox())!.width, what).toBeGreaterThan(110)
    return l
  }
  await showChat(chatId)
  await tool('browser_open_tab', {})
  for (const v of ['desktop', 'both', 'mobile', 'fit']) {
    await tool('browser_set_viewport', { viewport: v })
    await expect(window.locator('.browser-vp-btn.on:visible')).toHaveAttribute('title', new RegExp(v === 'fit' ? 'Responsive' : v, 'i'))
    await normal(v)
    await expect(window.locator('.browser-sim-frame:visible')).toHaveCount(0)
  }
  // The setting is kept for websites, which are still scaled.
  await tool('browser_set_viewport', { viewport: 'desktop' })
  await normal('desktop again')
  await shot('usual-split')
  // Low: it scrolls, down to the last row.
  await size(1200, 420)
  expect((await normal('low')).scrolls).toBe(true)
  await page.locator('button').last().evaluate((e) => e.scrollIntoView({ block: 'end' }))
  const [last, box] = [(await page.locator('button').last().boundingBox())!, (await page.boundingBox())!]
  expect(last.y + last.height).toBeLessThanOrEqual(box.y + box.height + 1)
  await shot('low-pane-scrolled')
  await size(1500, 900)
  await go('/Tomato%20beds')
  await expect(page).toHaveCount(0)
  await expect(window.locator('.browser-sim-frame:visible')).toHaveCount(1)
  expect(await tool('browser_evaluate', { expression: '"w" + innerWidth' })).toMatch(/w14[34]\d/)

  const again = async (keys: Record<string, string>): Promise<void> => {
    await window.evaluate((k) => Object.entries(k).forEach(([a, b]) => localStorage.setItem(a, b)), keys)
    await window.reload()
    await window.waitForSelector('.sidebar', { timeout: 20_000 })
    await showChat(chatId)
    await tool('browser_open_tab', {})
    await expect(page).toHaveCount(1)
  }
  // About 320 px: the least share the split gives the page.
  await again({ [`split:${wsId}`]: '0.8' })
  for (let i = 0; i < 3; i++) {
    const [w, wide] = [(await look()).host[2], await window.evaluate(() => innerWidth)]
    if (Math.abs(w - 320) > 6) await size(Math.round(wide + (320 - w) / 0.2), 900)
  }
  const narrow = await normal('narrow')
  expect(Math.abs(narrow.host[2] - 320)).toBeLessThan(12)
  expect(narrow.cut).toBeGreaterThan(0)
  await shot('narrow-320')
  await size(1500, 900)
  await again({ [`split:${wsId}`]: '0.55', 'cove.browserFirst': '1' })
  expect((await normal('full width')).host[2]).toBeGreaterThan(1000)
  await shot('full-width')
  await again({ 'cove.browserFirst': '0' })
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
  const covered = (sel: string): Promise<boolean> =>
    window.evaluate((s) => {
      const r = [...document.querySelectorAll(s)].find((x) => x.getClientRects().length)!.getBoundingClientRect()
      type Box = { x: number; y: number; w: number; h: number }
      return (window as unknown as { __agentGuard: () => { regions: Box[] } }).__agentGuard().regions.some((x) => x.x === r.x && x.y === r.y && x.w === r.width)
    }, sel)
  expect(await covered('[data-testid="new-tab"]')).toBe(true)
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

test('an agent’s pictures hold no list: not its tab’s own, and the window says what to cover on the screen', async () => {
  const unseen = (): Promise<number[][]> =>
    window.evaluate(() => {
      type Watch = { start: (id: number) => true; stop: (id: number) => { x: number; y: number; w: number; h: number }[] }
      const w = (window as unknown as { __agentLists: Watch }).__agentLists
      w.start(-1)
      return w.stop(-1).map((r) => [r.x, r.y, r.w, r.h].map(Math.round))
    })
  const box = async (sel: string): Promise<number[]> => {
    const b = (await window.locator(sel).boundingBox())!
    return [b.x, b.y, b.width, b.height].map(Math.round)
  }
  const picture = async (): Promise<string> => /"data":"([^"]+)"/.exec((await tool('browser_screenshot')).replace(/\\"/g, '"'))?.[1] ?? 'none'
  await showChat(chatId)
  await go('/Tomato%20beds')
  await expect.poll(unseen).toEqual([])
  await window.waitForTimeout(600)
  const plain = await picture()
  expect(plain.length).toBeGreaterThan(1000)
  await send('cove:menu-browser-history')
  await expect(window.locator('.blib-row').first()).toBeVisible()
  await window.waitForTimeout(400)
  // The address is said in the panel, never in a tooltip outside it.
  const row = window.locator('.blib-open').first()
  expect(await row.getAttribute('title')).toBeNull()
  await row.focus()
  await expect(window.locator('.blib-foot')).toContainText((await row.getAttribute('data-url'))!)
  expect(await unseen()).toEqual([await box('[data-testid="browser-library"]')])
  expect(await picture()).toBe(plain)
  const panelAt = await box('[data-testid="browser-library"]')
  await send('cove:menu-browser-history')
  await expect(window.locator('[data-testid="browser-library"]')).toHaveCount(0)
  // Opened and closed while a picture is taken: known afterwards, and forgotten by the next.
  await window.waitForTimeout(600)
  expect(await unseen()).toEqual([])
  await window.evaluate(() => (window as unknown as { __agentLists: { start: (id: number) => true } }).__agentLists.start(-2))
  await send('cove:menu-browser-history')
  await expect(window.locator('.blib-row').first()).toBeVisible()
  await send('cove:menu-browser-history')
  await expect(window.locator('[data-testid="browser-library"]')).toHaveCount(0)
  const meanwhile = await window.evaluate(() =>
    (window as unknown as { __agentLists: { stop: (id: number) => { x: number; y: number; w: number; h: number }[] } }).__agentLists
      .stop(-2)
      .map((r) => [r.x, r.y, r.w, r.h].map(Math.round))
  )
  expect(meanwhile).toContainEqual(panelAt)
  await window.waitForTimeout(600)
  // The new tab: the list, not the page round it.
  await tool('browser_open_tab', {})
  const list = '[data-testid="new-tab"]:visible [data-agent-unseen]'
  await expect(window.locator(`${list} button`).first()).toBeVisible()
  await expect.poll(async () => JSON.stringify(await unseen()) === JSON.stringify([await box(list)])).toBe(true)
  // ⌘K over it is not covered; what still shows beside it is.
  await expect(window.locator('[data-testid="new-tab"]:visible h2')).toHaveText('Most visited')
  const whole = (await unseen())[0]
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('menu:command-palette'))
  await expect(window.locator('.cmdk-item').first()).toBeVisible()
  await window.waitForTimeout(400)
  const over = await box('.cmdk-panel')
  const left = await unseen()
  const area = (r: number[]): number => r[2] * r[3]
  const shared = (r: number[]): number =>
    Math.max(0, Math.min(r[0] + r[2], over[0] + over[2]) - Math.max(r[0], over[0])) *
    Math.max(0, Math.min(r[1] + r[3], over[1] + over[3]) - Math.max(r[1], over[1]))
  const sum = (ns: number[]): number => ns.reduce((a, b) => a + b, 0)
  expect(shared(whole)).toBeGreaterThan(2000)
  // Not its middle; the rest of the list to the last corner.
  expect(sum(left.map(shared))).toBeLessThan(shared(whole) * 0.35)
  expect(sum(left.map(area))).toBeGreaterThanOrEqual(area(whole) - shared(whole))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('menu:command-palette'))
  await expect(window.locator('.cmdk-item')).toHaveCount(0)
  await expect.poll(unseen).toEqual([whole])
  const withList = await picture()
  await window.evaluate(() => window.cove.libraryClear('all'))
  await expect(window.locator('[data-testid="new-tab"]:visible')).toHaveCount(0)
  await window.waitForTimeout(400)
  expect(withList.length).toBeGreaterThan(1000)
  expect(await picture()).toBe(withList)
})

test('the quick search rows and what the address bar offers are out of an agent’s reach', async () => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('menu:command-palette'))
  await expect(window.locator('.cmdk-item').first()).toBeVisible()
  const marked = await window.evaluate(() => [...document.querySelectorAll('.cmdk-item[data-agent-off]')].map((e) => e.textContent))
  expect(marked.join()).toMatch(/Browser history.*Bookmarks/)
})
