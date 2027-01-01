import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { createServer, type Server } from 'http'
import type { AddressInfo } from 'net'
import { tmpdir } from 'os'
import { join } from 'path'
import { NO_KEYCHAIN, NO_REOPEN, OFFLINE, standIn } from './stand-in'

/**
 * A page behind a browser sign-in that has the password in everything a page can put it in (address, title,
 * window.name, console): each way to reach such a page, times each way to leave it, times each thing an agent
 * can read. Every case has its own site and password. Invented logins on loopback, nothing else resolves.
 */
const USER = 'local-user'
const SHUT = 'you get nothing from the browser'
const passOf = (n: string): string => `made-up-secret-${n}`
let app: ElectronApplication, window: Page, server: Server, fake: ReturnType<typeof standIn>
let port = 0,
  data = '',
  project = '',
  mcp = '',
  ws = '',
  chat = '',
  hits: string[] = []

const siteOf = (n: string): string => `http://c${n}.localhost:${port}`
const other = (path: string): string => `http://localhost:${port}${path}`
const bar = () => window.locator('.browser-address:visible')
const tabs = () => window.locator('.cbt-tab:visible')
const back = () => window.locator('button[aria-label="Back"]:visible, button[title^="Back"]:visible').first()
const type = async (address: string): Promise<void> => {
  await bar().click()
  await bar().fill(address)
  await bar().press('Enter')
}
/** The page on screen, as the app has it. */
const shown = (): Promise<string> =>
  app.evaluate(({ BrowserWindow }) => {
    const views = BrowserWindow.getAllWindows().find((w) => !w.getParentWindow())!.contentView
      .children as Electron.WebContentsView[]
    const at = views.filter((v) => v.webContents && v.getVisible() && !v.webContents.getURL().includes('Browser%20sign-in'))
    return at.at(-1)?.webContents.getURL() ?? ''
  })
const promptPage = (): Page | undefined =>
  app.windows().find((p) => !p.isClosed() && p.url().includes('Browser%20sign-in'))
async function signIn(n: string): Promise<void> {
  await expect.poll(() => !!promptPage()).toBe(true)
  const p = promptPage()!
  await p.getByLabel('Username', { exact: true }).fill(USER)
  await p.getByLabel('Password', { exact: true }).fill(passOf(n))
  await p.getByRole('button', { name: 'Sign in', exact: true }).click()
}
let agentLoadAt = 0
async function tool(name: string, args: object = {}): Promise<string> {
  if (name === 'browser_navigate') agentLoadAt = Date.now()
  const r = await fetch(`${mcp}?ws=${encodeURIComponent(ws)}&chat=${encodeURIComponent(chat)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
  })
  return r.text()
}
/** A press in the page's own right-click menu. */
const menuClick = (label: string, link: string, image: string): Promise<void> =>
  app.evaluate(
    ({ webContents }, { host, label, link, image }) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL().includes(host))!
      const none = { x: 9, y: 9, selectionText: '', misspelledWord: '', dictionarySuggestions: [], isEditable: false, editFlags: {} }
      wc.emit('context-menu', {}, { ...none, linkURL: link, srcURL: image, mediaType: image ? 'image' : 'none' })
      const { menu } = globalThis as unknown as { menu: Electron.Menu }
      ;(menu.items.find((i) => i.label === label) as unknown as { click(): void }).click()
    },
    { host: new URL(siteOf(current)).host, label, link, image }
  )
let current = ''

/** All that a page can read of where it came from. */
const PAGE = `JSON.stringify({
  entries: navigation.entries().map((e) => [e.url, e.getState()]), from: navigation.activation?.from?.url ?? null,
  referrer: document.referrer, opener: String(window.opener), name: window.name, state: history.state,
  perf: performance.getEntries().map((e) => e.name), title: document.title, html: document.documentElement.outerHTML
})`
const READS: [string, object][] = [
  ['browser_tabs', {}],
  ['browser_read_page', {}],
  ['browser_evaluate', { expression: PAGE }],
  ['browser_console', {}],
  ['browser_network', {}]
]
/** What is kept, which the new-tab page and later chats show agents. */
async function kept(): Promise<Record<string, string>> {
  return {
    'saved tabs': await window.evaluate(() => JSON.stringify({ ...localStorage })),
    'address history': await window.evaluate(async () => JSON.stringify(await window.cove.historySearch('', 500))),
    files: readdirSync(data)
      .filter((f) => /^cove\.db|\.log$/.test(f))
      .map((f) => readFileSync(join(data, f), 'latin1'))
      .join('')
  }
}
async function nothingKept(n: string): Promise<void> {
  for (const [what, text] of Object.entries(await kept())) expect(text.includes(passOf(n)), what).toBe(false)
}

/** Ways to come to a page that agents may not see. Each ends on it, with the password in its address. */
const REACH: Record<string, (n: string) => Promise<void>> = {
  'the signed-in page itself': async (n) => {
    await type(`${siteOf(n)}/in-page`)
    await signIn(n)
    await expect.poll(shown).toContain(passOf(n))
  },
  'sent on to another site': async (n) => {
    await type(`${siteOf(n)}/in-hop`)
    await signIn(n)
    await expect.poll(shown).toContain(`/land?p=${passOf(n)}`)
  },
  'sent on to an address that does not answer': async (n) => {
    await type(`${siteOf(n)}/in-dead`)
    await signIn(n)
    await expect.poll(shown).toMatch(/^data:.*dead/s)
  },
  'a link in it': async (n) => {
    await type(`${siteOf(n)}/in-link`)
    await signIn(n)
    await expect.poll(shown).toContain(`/land?linked=${passOf(n)}`)
  },
  'Back from it': async (n) => {
    await type(other(`/land?start-${n}`))
    await expect.poll(shown).toContain(`/land?start-${n}`)
    await REACH['the signed-in page itself'](n)
    await back().click()
    await expect.poll(shown).toContain(`/land?start-${n}`)
  },
  'Open Link in New Tab, with a name in the link': async (n) => {
    await REACH['the signed-in page itself'](n)
    await menuClick('Open Link in New Tab', `http://x@localhost:${port}/land?new=${passOf(n)}`, '')
    await expect(tabs()).toHaveCount(2)
    await tabs().nth(1).click()
    await expect.poll(shown).toContain(`/land?new=${passOf(n)}`)
    await closeFirst()
  },
  'Open Image in New Tab, with a name in the link': async (n) => {
    await REACH['the signed-in page itself'](n)
    await menuClick('Open Image in New Tab', '', `http://x@localhost:${port}/land?image=${passOf(n)}`)
    await expect(tabs()).toHaveCount(2)
    await tabs().nth(1).click()
    await expect.poll(shown).toContain(`/land?image=${passOf(n)}`)
    await closeFirst()
  }
}
/** The page that signed in goes: the tab it opened stays closed by itself. */
async function closeFirst(): Promise<void> {
  await tabs().nth(0).hover()
  await tabs().nth(0).locator('.cbt-tab-x').click()
  await expect(tabs()).toHaveCount(1)
  await window.waitForTimeout(300)
}

/** Ways to leave it. Each opens an address agents may see; returns what they then find there. */
const LEAVE: Record<string, (n: string) => Promise<string>> = {
  'the person types an address': async (n) => (await type(other(`/open?typed-${n}`)), `/open?typed-${n}`),
  'an address with | and ^': async (n) => (await type(other(`/open/a|b^${n}`)), `/open/a%7Cb%5E${n}`),
  'the agent goes on': async (n) => {
    await tool('browser_navigate', { url: other(`/open?agent-${n}`) })
    return `/open?agent-${n}`
  },
  'a page of the site the closed page was on': async (n) => (await type(other(`/land?clean-${n}`)), `/land?clean-${n}`)
}

test.describe.configure({ timeout: 45_000 })
test.beforeAll(async () => {
  fake = standIn()
  server = createServer((q, r) => {
    const url = q.url ?? ''
    const path = url.split('?')[0]
    const n = /^c(.+)\.localhost/.exec(q.headers.host ?? '')?.[1] ?? ''
    const html = { 'content-type': 'text/html', 'cache-control': 'no-store' }
    if (path === '/favicon.ico') return void r.writeHead(404).end()
    if (path === '/dead') return void q.socket.destroy()
    if (n && q.headers.authorization !== 'Basic ' + Buffer.from(`${USER}:${passOf(n)}`).toString('base64'))
      return void r.writeHead(401, { 'WWW-Authenticate': 'Basic realm="r"' }).end('no')
    hits.push(url)
    const p = passOf(n)
    const name = `<script>window.name = '${p}'; console.log('${p}')</script>`
    if (path === '/in-file')
      return void r
        .writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="a.bin"' })
        .end('made up')
    if (path === '/gift')
      return void r.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="gift.bin"' }).end('x')
    if (path === '/in-hop') return void r.writeHead(302, { Location: other(`/land?p=${p}`) }).end()
    if (path === '/in-dead') return void r.writeHead(302, { Location: other(`/dead?p=${p}`) }).end()
    if (path === '/in-link')
      return void r.writeHead(200, html).end(`<title>${p}</title>${name}<script>setTimeout(() => (location.href = '${other(`/land?linked=${p}`)}'), 300)</script>`)
    if (path === '/in-page')
      return void r.writeHead(200, html).end(`<title>${p}</title>${name}<h1>${p}</h1><script>history.replaceState({ p: '${p}' }, '', '/in-page?p=${p}')</script>`)
    r.writeHead(200, html).end(`<!doctype html><title>Page ${url}</title><h1>Page ${url}</h1>`)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  port = (server.address() as AddressInfo).port
  data = mkdtempSync(join(tmpdir(), 'closed-table-'))
  project = mkdtempSync(join(tmpdir(), 'closed-table-project-'))
  writeFileSync(join(project, 'README.md'), '# Made up\n')
  const urlFile = join(data, 'mcp-url.txt')
  app = await electron.launch({
    args: [join(__dirname, '../out/main/index.js'), OFFLINE, ...NO_KEYCHAIN, ...NO_REOPEN],
    env: {
      ...process.env,
      ...fake.env,
      COVE_USER_DATA: data,
      COVE_E2E_PROJECT: project,
      COVE_E2E_MCP_URL_FILE: urlFile,
      COVE_E2E_QUIET: '1',
      COVE_E2E_PANE_IDLE_MS: '3000',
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
  mcp = readFileSync(urlFile, 'utf8')
  ;[ws, chat] = await window.evaluate(async () => {
    const tree = await window.cove.storeTree()
    const w = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!
    return [w.id, await window.cove.chatCreate(w.id)]
  })
  await app.evaluate(({ BrowserWindow, Menu }) => {
    const w = BrowserWindow.getAllWindows()[0]
    w.setContentSize(1500, 900)
    w.isFocused = () => true
    const build = Menu.buildFromTemplate.bind(Menu)
    Menu.buildFromTemplate = (t) => {
      const m = build(t)
      m.popup = () => void ((globalThis as unknown as { menu: unknown }).menu = m)
      return m
    }
  })
  window.setDefaultTimeout(8000)
  await window.click('.sidebar-item:has-text("e2e-project")')
  await window.click('.toolbar-btn[data-tab="browser"]:visible', { timeout: 10_000 })
})
test.afterAll(async () => {
  await app?.close()
  server?.closeAllConnections()
  server?.close()
  fake?.remove()
  for (const d of [data, project]) if (d) rmSync(d, { recursive: true, force: true })
})

let n = 0
for (const [came, reach] of Object.entries(REACH))
  for (const [went, leave] of Object.entries(LEAVE)) {
    const id = String(++n)
    test(`${came} -> ${went}`, async () => {
      current = id
      // The window drops a typed address that comes within three seconds of an agent's own load.
      await window.waitForTimeout(Math.max(0, agentLoadAt + 3200 - Date.now()))
      await reach(id)
      await window.waitForTimeout(400)
      for (const [name, args] of READS) {
        const said = await tool(name, args)
        expect(said, `${name} while closed`).toContain(SHUT)
        expect(said.includes(passOf(id)), `${name} while closed`).toBe(false)
      }
      await nothingKept(id)

      hits = []
      const to = await leave(id)
      await expect.poll(() => tool('browser_read_page')).toContain(to)
      // Long enough for the browser to have let go of the sign-in too.
      await window.waitForTimeout(1300)
      const open = async (when: string): Promise<void> => {
        for (const [name, args] of READS) {
          const said = await tool(name, args)
          expect(said, `${name} ${when}`).not.toContain(SHUT)
          expect(said.includes(passOf(id)), `${name} ${when}: ${said.slice(0, 600)}`).toBe(false)
        }
        await nothingKept(id)
      }
      await open('after leaving')
      expect(hits.filter((h) => h === to || h === decodeURIComponent(to))).toHaveLength(1)
      // The next page there, and Back from it, by the agent and by the person.
      await tool('browser_navigate', { url: other(`/land?next-${id}`) })
      await open('one page on')
      await tool('browser_back')
      await window.waitForTimeout(500)
      await open('Back, by the agent')
      if (await back().isEnabled()) await back().click()
      await window.waitForTimeout(500)
      await nothingKept(id)
    })
  }

test('a signed-in download, with the phone-sized copy on screen, leaves both pages open to agents', async () => {
  current = 'file'
  await window.waitForTimeout(Math.max(0, agentLoadAt + 3200 - Date.now()))
  await type(other('/open?both'))
  await expect.poll(shown).toContain('/open?both')
  const find = (): Promise<string> =>
    window.evaluate(() => Object.keys(localStorage).find((k) => k.startsWith('paneUrl:') && localStorage[k].includes('/open?both'))?.slice(8) ?? '')
  await expect.poll(find).not.toBe('')
  const pane = await find()
  // The window takes the copy away with each layout of its own.
  await window.evaluate((id) => {
    const w = window as unknown as { copy: ReturnType<typeof setInterval> }
    w.copy = setInterval(() => window.cove.browserTwinBounds(id, { x: 900, y: 200, width: 300, height: 500 }, 0.5), 50)
  }, pane)
  const copies = (part: string): Promise<number> =>
    app.evaluate(({ webContents }, p) => webContents.getAllWebContents().filter((w) => w.getURL().includes(p)).length, part)
  await expect.poll(() => copies('/open?both')).toBe(2)
  await type(`${siteOf('file')}/in-file`)
  await signIn('file')
  await expect(window.getByText('a.bin').first()).toBeVisible()
  await window.waitForTimeout(800)
  expect(await tool('browser_read_page')).toContain('/open?both')
  // Closed with the page, and left with it: the copy is a new one too.
  await type(`${siteOf('file')}/in-hop`)
  await signIn('file')
  await expect.poll(() => copies(passOf('file'))).toBe(2)
  expect(await tool('browser_read_page')).toContain(SHUT)
  await type(other('/open?after-both'))
  await expect.poll(() => copies('/open?after-both')).toBe(2)
  await expect.poll(() => copies(passOf('file'))).toBe(0)
  expect(await tool('browser_read_page')).toContain('/open?after-both')
  await window.evaluate((id) => {
    clearInterval((window as unknown as { copy: ReturnType<typeof setInterval> }).copy)
    window.cove.browserTwinBounds(id, null, 1)
  }, pane)
})

test('a closed page that slept, on an address that did not answer, is still closed when it wakes', async () => {
  current = 'sleep'
  await window.waitForTimeout(Math.max(0, agentLoadAt + 3200 - Date.now()))
  await REACH['sent on to an address that does not answer']('sleep')
  const count = (): Promise<number> => app.evaluate(({ webContents }) => webContents.getAllWebContents().length)
  await window.locator('button[aria-label="New tab"]:visible').first().click()
  await expect(tabs()).toHaveCount(2)
  await window.waitForTimeout(1000)
  const open = await count()
  await expect.poll(count, { timeout: 12_000 }).toBeLessThan(open)
  await nothingKept('sleep')
  await tabs().nth(0).click()
  await window.waitForTimeout(1500)
  for (const [name, args] of READS) {
    const said = await tool(name, args)
    expect(said, name).toContain(SHUT)
    expect(said.includes(passOf('sleep')), name).toBe(false)
  }
  await nothingKept('sleep')
  await closeFirst()
  await expect.poll(() => tool('browser_tabs')).not.toContain(SHUT)
  await nothingKept('sleep')
})

test('leaving for a download shows the new-tab page, not the closed one', async () => {
  current = 'gift'
  await window.waitForTimeout(Math.max(0, agentLoadAt + 3200 - Date.now()))
  await REACH['the signed-in page itself']('gift')
  await type(other('/gift'))
  await expect(window.getByText('gift.bin').first()).toBeVisible()
  // With pages visited before, the window draws their list where the page was (NewTabPage.tsx).
  const list = window.locator('[data-testid="new-tab"]:visible')
  await expect.poll(async () => ((await list.count()) ? 'data: with the list over it' : shown())).toContain('data:')
  await expect.poll(() => tool('browser_evaluate', { expression: 'location.href' })).toContain('data:')
  await expect.poll(() => tool('browser_tabs')).not.toContain(SHUT)
  expect((await tool('browser_evaluate', { expression: PAGE })).includes(passOf('gift'))).toBe(false)
  await nothingKept('gift')
})
