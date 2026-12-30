import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { join } from 'path'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'fs'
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

async function tool(name: string, args: object = {}): Promise<string> {
  const q = `ws=${encodeURIComponent(ids[0])}&chat=${encodeURIComponent(ids[1])}`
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
    r.writeHead(right ? 200 : 401, { 'content-type': 'text/html', 'www-authenticate': 'Basic realm="x"' })
    r.end(right ? '<title>Reports</title>signed in' : '<title>No</title>refused')
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()))
  port = (server.address() as AddressInfo).port
  dataDir = mkdtempSync(join(tmpdir(), 'cove-address-data-'))
  projectDir = mkdtempSync(join(tmpdir(), 'cove-address-proj-'))
  writeFileSync(join(projectDir, 'README.md'), '# e2e\n')
  const urlFile = join(dataDir, 'mcp-url.txt')
  app = await electron.launch({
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

test('none of our own files hold it', () => {
  const found = readdirSync(dataDir)
    .filter((f) => statSync(join(dataDir, f)).isFile())
    .filter((f) => leaks(readFileSync(join(dataDir, f), 'latin1')))
  expect(found).toEqual([])
})
