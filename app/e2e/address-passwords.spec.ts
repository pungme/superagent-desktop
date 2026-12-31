import { test, expect, chromium, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { join } from 'path'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { createServer, type Server } from 'http'
import type { AddressInfo } from 'net'

/**
 * An address typed as http://name:password@site signs the person in, and nothing we save, log, show
 * or tell an agent keeps the name and password. Made-up login, local server only.
 */
const USER = 'made-up-user'
const PASS = 'made-up-password'
let app: ElectronApplication
let window: Page
let dataDir: string
let projectDir: string
let server: Server
let port = 0
let mcpUrl = ''
let ids: string[] = []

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
    const right = q.headers.authorization === 'Basic ' + Buffer.from(`${USER}:${PASS}`).toString('base64')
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
  // "Brave" is Playwright's own Chromium without a window: never the person's browser.
  const apps = join(dataDir, 'apps')
  const mac = join(apps, 'Brave Browser.app/Contents/MacOS')
  mkdirSync(mac, { recursive: true })
  writeFileSync(
    join(mac, 'Brave Browser'),
    `#!/bin/sh\nexec "${chromium.executablePath()}" --headless=new --use-mock-keychain --password-store=basic "$@"\n`,
    { mode: 0o755 }
  )
  const urlFile = join(dataDir, 'mcp-url.txt')
  app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', join(__dirname, '..', 'out', 'main', 'index.js')],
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
  expect(await tool('browser_use', { which: 'yours' }, mine)).toContain('Brave')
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

test('none of our own files hold it', () => {
  const found = readdirSync(dataDir)
    .filter((f) => statSync(join(dataDir, f)).isFile())
    .filter((f) => leaks(readFileSync(join(dataDir, f), 'latin1')))
  expect(found).toEqual([])
})
