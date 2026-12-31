import { test, expect, chromium, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { join } from 'path'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { createServer, type Server } from 'http'
import type { AddressInfo } from 'net'

/**
 * An address typed as http://name:password@site signs the person in, and nothing we save, log, show
 * or tell an agent keeps the name and password. Made-up login, local server only: no browser here can
 * find any other address (OFFLINE), so a login that is taken for a search does not leave this Mac either.
 */
const USER = 'made-up-user'
const PASS = 'made-up-password'
const OFFLINE = '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'
let app: ElectronApplication
let window: Page
let dataDir: string
let projectDir: string
let server: Server
let port = 0
let mcpUrl = ''
let ids: string[] = []
/** What the server was asked: host, path and the login that came with it. */
let asked: { host: string; url: string; login: string }[] = []

const leaks = (s: string): boolean => s.includes(PASS) || s.includes(USER)

async function tool(name: string, args: object = {}, chat = ids[1]): Promise<string> {
  const q = `ws=${encodeURIComponent(ids[0])}&chat=${encodeURIComponent(chat)}`
  const r = await fetch(`${mcpUrl}?${q}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
  })
  return r.text()
}

async function go(address: string): Promise<void> {
  const bar = window.locator('.browser-address:visible')
  await bar.fill(address)
  await bar.press('Enter')
}

test.beforeAll(async () => {
  server = createServer((q, r) => {
    const login = Buffer.from((q.headers.authorization ?? '').replace('Basic ', ''), 'base64').toString()
    asked.push({ host: q.headers.host ?? '', url: q.url ?? '', login })
    const right = login === `${USER}:${PASS}`
    // A page anyone may read, with links that have a login in them, as another site might have.
    if (q.url === '/links') {
      const to = `http://${USER}:${PASS}@localhost:${port}`
      return void r
        .writeHead(200, { 'content-type': 'text/html' })
        .end(`<title>Links</title><a href="${to}/here">same tab</a> <a target="_blank" href="${to}/beside">new tab</a>`)
    }
    if (q.url === '/away')
      return void r.writeHead(302, { location: `http://127.0.0.1:${port}/other-site` }).end()
    if (q.url === '/never')
      return void r
        .writeHead(401, { 'content-type': 'text/html', 'www-authenticate': 'Basic realm="never"' })
        .end('refused')
    if (right && q.url === '/file')
      return void r
        .writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="made-up.bin"' })
        .end('made up')
    r.writeHead(right ? 200 : 401, { 'content-type': 'text/html', 'www-authenticate': 'Basic realm="x"' })
    r.end(right ? '<title>Reports</title>signed in' : '<title>No</title>refused')
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()))
  port = (server.address() as AddressInfo).port
  dataDir = mkdtempSync(join(tmpdir(), 'cove-address-data-'))
  projectDir = mkdtempSync(join(tmpdir(), 'cove-address-proj-'))
  writeFileSync(join(projectDir, 'README.md'), '# e2e\n')
  // As an older version logged them.
  for (const f of ['pane-debug.log', 'pane-debug.log.old'])
    writeFileSync(join(dataDir, f), `then agent-navigate p http://${USER}:${PASS}@localhost/x\nthen navigate-dropped p http://${USER}:a#${PASS}@localhost/\n`)
  // Every browser here is Playwright's own Chromium without a window: never one of the person's,
  // whichever of them this Mac opens links with.
  const apps = join(dataDir, 'apps')
  for (const name of ['Brave Browser', 'Google Chrome', 'Microsoft Edge']) {
    const mac = join(apps, `${name}.app/Contents/MacOS`)
    mkdirSync(mac, { recursive: true })
    writeFileSync(
      join(mac, name),
      `#!/bin/sh\nexec "${chromium.executablePath()}" --headless=new --use-mock-keychain --password-store=basic '${OFFLINE}' "$@"\n`,
      { mode: 0o755 }
    )
  }
  const urlFile = join(dataDir, 'mcp-url.txt')
  app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', OFFLINE, join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: dataDir,
      COVE_E2E_PROJECT: projectDir,
      COVE_E2E_MCP_URL_FILE: urlFile,
      COVE_E2E_BROWSER_DIR: apps,
      NODE_ENV: 'production'
    }
  })
  // Every address a page here sets out for, so a test can say none was a search.
  await app.evaluate(({ app: a, webContents }) => {
    const went: string[] = []
    ;(globalThis as unknown as { went: string[] }).went = went
    const follow = (wc: Electron.WebContents): void =>
      void wc.on('did-start-navigation', (d) => void went.push(d.url))
    webContents.getAllWebContents().forEach(follow)
    a.on('web-contents-created', (_e, wc) => follow(wc))
  })
  window = await app.firstWindow()
  await window.waitForLoadState('domcontentloaded')
  await window.evaluate((old) => {
    localStorage.setItem('cove.onboarded', '1')
    localStorage.setItem('cove.connectionsOffered', '1')
    localStorage.setItem('cove.stripApps.v1', '{"builtins":["browser"],"removed":[]}')
    // As the released app saved it.
    localStorage.setItem('paneUrl:gone::chat', old)
  }, `http://old-user:old-password@localhost:${port}/old`)
  await window.reload()
  await window.waitForSelector('.sidebar', { timeout: 20_000 })
  await expect.poll(() => existsSync(urlFile)).toBe(true)
  mcpUrl = readFileSync(urlFile, 'utf8')
  ids = await window.evaluate(async () => {
    const ws = (await window.cove.storeTree()).flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!
    return [ws.id, await window.cove.chatCreate(ws.id)]
  })
  await window.click('.sidebar-item:has-text("e2e-project")')
  await window.click('.toolbar-btn[data-tab="browser"]:visible', { timeout: 10_000 })
})

test.afterAll(async () => {
  await app?.close()
  server?.closeAllConnections()
  server?.close()
  for (const d of [dataDir, projectDir]) if (d) rmSync(d, { recursive: true, force: true })
})

test('a page saved by an older version is cleaned when the window starts', async () => {
  expect(await window.evaluate(() => localStorage.getItem('paneUrl:gone::chat'))).toBe(`http://localhost:${port}/old`)
})

test('an address typed with a name and password signs in and is kept without them', async () => {
  await go(`http://${USER}:${PASS}@localhost:${port}/reports`)
  await expect(window.locator('.browser-address:visible')).toHaveValue(`http://localhost:${port}/reports`)
  await expect.poll(() => tool('browser_read_page')).toContain('signed in')
  await expect
    .poll(() => window.evaluate(async () => JSON.stringify(await window.cove.historySearch('reports'))))
    .toContain(`http://localhost:${port}/reports`)
  await window.waitForTimeout(1500)
  expect(leaks(await window.evaluate(async () => JSON.stringify(await window.cove.historySearch(''))))).toBe(false)
  expect(leaks(await window.evaluate(() => JSON.stringify({ ...localStorage })))).toBe(false)
  for (const [name, args] of [
    ['browser_tabs', {}],
    ['browser_read_page', {}],
    ['browser_reload', {}],
    ['browser_network', {}],
    [
      'browser_evaluate',
      {
        expression:
          'JSON.stringify({html: document.documentElement.outerHTML, href: location.href, url: document.URL, base: document.baseURI, nav: navigation.entries().map(e => e.url), perf: performance.getEntries().map(e => e.name)})'
      }
    ]
  ] as const)
  {
    const said = await tool(name, args)
    expect(leaks(said), `${name}: ${said}`).toBe(false)
  }
})

test('nor does the error page of a site that is not there', async () => {
  // Asked again: an address that comes right after an agent's own load is taken for the window's restore.
  await expect(async () => {
    await go(`http://${USER}:${PASS}@localhost:1/gone`)
    await window.waitForTimeout(500)
    expect(await tool('browser_read_page')).toContain('localhost:1/gone')
  }).toPass({ timeout: 20_000 })
  expect(leaks(await tool('browser_read_page'))).toBe(false)
  expect(leaks(await tool('browser_evaluate', { expression: 'document.documentElement.outerHTML' }))).toBe(false)
  expect(leaks(await tool('browser_tabs'))).toBe(false)
})

test('the address bar does not keep it either: a page already open, a download, no address at all', async () => {
  const bar = window.locator('.browser-address:visible')
  const page = `http://localhost:${port}/reports`
  await expect(async () => {
    await go(page)
    await window.waitForTimeout(500)
    expect(await tool('browser_read_page')).toContain(page)
  }).toPass({ timeout: 20_000 })
  for (const path of ['reports', 'file']) {
    await go(`http://${USER}:${PASS}@localhost:${port}/${path}`)
    await window.waitForTimeout(700)
    expect(leaks(await bar.inputValue()), path).toBe(false)
  }
  await go(`http://${USER}:a#${PASS}@localhost:${port}/`)
  await window.waitForTimeout(700)
  expect(leaks(await bar.inputValue())).toBe(false)
  expect(leaks(await tool('browser_tabs'))).toBe(false)
})

test('nor does an agent see it when the chat uses another browser', async () => {
  const mine = await window.evaluate((w) => window.cove.chatCreate(w), ids[0])
  const other = await window.evaluate((w) => window.cove.chatCreate(w), ids[0])
  expect(await tool('browser_use', { which: 'yours' }, mine)).toMatch(/Brave|Chrome|Edge/)
  await tool('browser_navigate', { url: `http://${USER}:${PASS}@localhost:${port}/reports` }, mine)
  for (const [name, args] of [
    ['browser_tabs', {}],
    ['browser_read_page', {}],
    ['browser_network', {}],
    ['browser_evaluate', { expression: '[document.URL, document.baseURI, navigation.entries().map(e => e.url)]' }]
  ] as const) {
    const said = await tool(name, args, mine)
    expect(said).toContain('/reports')
    expect(leaks(said), `${name}: ${said}`).toBe(false)
  }
  await tool('browser_use', { which: 'yours' }, other)
  const list = await tool('browser_tabs', {}, other)
  expect(list).toContain(`http://localhost:${port}/reports`)
  expect(leaks(list)).toBe(false)
})

test('typed without http:// it is an address, and never goes to a search', async () => {
  await expect(async () => {
    await go(`${USER}:${PASS}@localhost:${port}/a|b^c`)
    await window.waitForTimeout(500)
    expect(await tool('browser_read_page')).toContain('signed in')
    expect(asked.at(-1)!.login).toBe(`${USER}:${PASS}`)
  }).toPass({ timeout: 20_000 })
  // Not even one that cannot be an address.
  await go(`open ${USER}:${PASS}@server please`)
  await window.waitForTimeout(1500)
  const went = await app.evaluate(() => (globalThis as unknown as { went: string[] }).went)
  expect(went.some((u) => u.includes('google') && u.includes('server'))).toBe(true)
  expect(went.filter((u) => u.includes('google') && leaks(u))).toEqual([])
  expect(leaks(await window.locator('.browser-address:visible').inputValue())).toBe(false)
  expect(leaks(await tool('browser_tabs'))).toBe(false)
  expect(leaks(await window.evaluate(async () => JSON.stringify(await window.cove.historySearch(''))))).toBe(false)
  expect(leaks(await window.evaluate(() => JSON.stringify({ ...localStorage })))).toBe(false)
})

/** Asked of the page itself, as numbers: nothing we remove from an answer can make these pass. */
const IN_PAGE =
  '[new URL(document.URL).password.length, navigation.entries().filter(e => e.url.includes("@")).length, navigation.entries().length].join("/")'

test.describe('in the other browser', () => {
  let chat = ''
  const nav = (path: string, at = `localhost:${port}`): Promise<string> =>
    tool('browser_navigate', { url: `http://${USER}:${PASS}@${at}${path}` }, chat)
  const inPage = (): Promise<string> => tool('browser_evaluate', { expression: IN_PAGE }, chat)
  test.beforeAll(async () => {
    chat = await window.evaluate((w) => window.cove.chatCreate(w), ids[0])
    await tool('browser_use', { which: 'yours' }, chat)
  })

  test('the page signs in without the login in it, also after moving on', async () => {
    await nav('/one')
    expect(await tool('browser_read_page', {}, chat)).toContain('signed in')
    expect(await inPage()).toContain('0/0/')
    await tool('browser_navigate', { url: `http://localhost:${port}/two` }, chat)
    expect(await tool('browser_read_page', {}, chat)).toContain('signed in')
    expect(await inPage()).toContain('0/0/')
  })

  test('a site that is not there: neither the words of the error page nor a picture', async () => {
    const said = await nav('/gone', 'localhost:1')
    const read = await tool('browser_read_page', {}, chat)
    expect(read).toContain('localhost:1/gone')
    expect(leaks(said + read)).toBe(false)
    expect(await tool('browser_evaluate', { expression: 'document.documentElement.outerHTML.includes("@localhost")' }, chat)).toContain('false')
  })

  test('the login goes to its own site only, and once', async () => {
    asked = []
    await nav('/away')
    expect(asked.filter((a) => a.url === '/other-site').length).toBeGreaterThan(0)
    expect(asked.filter((a) => a.host.startsWith('127.') && a.login)).toEqual([])
    asked = []
    await tool('browser_navigate', { url: `http://wrong-user:wrong-password@localhost:${port}/never` }, chat)
    expect(asked.filter((a) => a.login.startsWith('wrong-user')).length).toBe(1)
  })

  test('a link with a login, in our own tab: gone before the next step', async () => {
    await tool('browser_navigate', { url: `http://localhost:${port}/links` }, chat)
    await tool('browser_click', { text: 'same tab' }, chat)
    await window.waitForTimeout(1000)
    expect(await inPage()).toContain('0/0/1')
    expect(await tool('browser_read_page', {}, chat)).toContain('signed in')
  })

  test('a tab we did not open keeps its Back, and no answer has the login', async () => {
    await tool('browser_navigate', { url: `http://localhost:${port}/links` }, chat)
    await tool('browser_click', { text: 'new tab' }, chat)
    await window.waitForTimeout(1000)
    const list = await tool('browser_tabs', {}, chat)
    const index = Number(/(\d+)[^\n\\]*\/beside/.exec(list.replace(/\\n/g, '\n'))?.[1])
    expect(await tool('browser_switch_tab', { index }, chat)).toContain('yours now')
    await tool('browser_evaluate', { expression: 'void (location.href = "/after")' }, chat)
    await window.waitForTimeout(1000)
    // Not cleared: the page still has it, and Back works.
    expect(await inPage()).toMatch(/\d+\/[12]\/2/)
    for (const expression of [
      'navigation.entries().map(e => e.url)',
      'new URL(navigation.entries()[0].url).password',
      '"it is " + new URL(navigation.entries()[0].url).password + " there"',
      'encodeURIComponent(navigation.entries()[0].url)'
    ]) {
      const said = await tool('browser_evaluate', { expression }, chat)
      expect(leaks(said), `${expression}: ${said}`).toBe(false)
    }
    await tool('browser_back', {}, chat)
    await window.waitForTimeout(700)
    const read = await tool('browser_read_page', {}, chat)
    expect(read).toContain('/beside')
    expect(leaks(read)).toBe(false)
  })
})

test('none of our own files hold it', () => {
  const found = readdirSync(dataDir)
    .filter((f) => statSync(join(dataDir, f)).isFile())
    .filter((f) => leaks(readFileSync(join(dataDir, f), 'latin1')))
  expect(found).toEqual([])
})
