import { test, expect, chromium, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { join } from 'path'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { createServer, type Server } from 'http'
import type { AddressInfo } from 'net'
import { HELD_FORMS } from '../src/test/held-forms'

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
/** Another site, which signs nobody in: what it was sent. */
let other: Server
let otherPort = 0
let otherAsked: string[] = []
let mcpUrl = ''
let ids: string[] = []
/** What the server was asked: host, path and the login that came with it. */
let asked: { host: string; url: string; login: string; method: string }[] = []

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

/** ADDRESS_SHOTS=<dir>: pictures of the window's own part, light and dark. */
async function shot(name: string): Promise<void> {
  const dir = process.env.ADDRESS_SHOTS
  if (!dir) return
  mkdirSync(dir, { recursive: true })
  for (const theme of ['light', 'dark']) {
    await window.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
    await window.waitForTimeout(400)
    await window.screenshot({ path: join(dir, `${name}-${theme}.png`) })
  }
}

async function go(address: string): Promise<void> {
  const bar = window.locator('.browser-address:visible')
  await bar.fill(address)
  await bar.press('Enter')
}

test.beforeAll(async () => {
  server = createServer((q, r) => {
    const login = Buffer.from((q.headers.authorization ?? '').replace('Basic ', ''), 'base64').toString()
    asked.push({ host: q.headers.host ?? '', url: q.url ?? '', login, method: q.method ?? '' })
    const right = login === `${USER}:${PASS}`
    // A page anyone may read, with links that have a login in them, as another site might have.
    if (q.url?.startsWith('/links')) {
      const to = `http://${USER}:${PASS}@localhost:${port}`
      return void r
        .writeHead(200, { 'content-type': 'text/html' })
        .end(`<title>Links</title><a href="${to}/here">same tab</a> <a target="_blank" href="${to}/beside">new tab</a>`)
    }
    const open = (body: string): void => void r.writeHead(200, { 'content-type': 'text/html' }).end(body)
    // Signs in whoever asks: what came with it is in `asked`.
    if (q.url?.startsWith('/any')) return login.endsWith(`${PASS}-${q.url.slice(4)}`) ? open('<title>Any</title>signed in') : void r.writeHead(401, { 'www-authenticate': `Basic realm="${q.url}"` }).end('no')
    // Says its own address, as a visitor counter does, in every way a page can.
    if (q.url?.startsWith('/tells'))
      return open(
        `<title>Tells</title><script>const u = new URL(document.URL), pw = u.password
        document.title = 'title ' + [...pw].join('.')
        console.log('own ' + pw + ' ' + [...pw].join(' ')); console.error(document.URL)
        new Image().src = '/collect?dl=' + encodeURIComponent(document.URL)
        fetch('/collect-late?dl=' + encodeURIComponent(document.URL), { keepalive: true })
        ${q.url.includes('alert') ? "alert('pw ' + pw)" : ''}</script>told`
      )
    if (q.url?.startsWith('/collect-late')) return void setTimeout(() => open('ok'), 1200)
    if (q.url?.startsWith('/collect')) return open('ok')
    if (q.url === '/telling-links')
      return open(['tells', 'tells?alert'].map((x) => `<a href="http://${USER}:${PASS}@localhost:${port}/${x}">${x} link</a> <a target="_blank" href="http://${USER}:${PASS}@localhost:${port}/${x}">${x} tab</a>`).join(' '))
    if (q.url === '/skip') return open('<title>Skip</title><script>location.replace("/links?skipped")</script>x')
    if (q.url === '/skip-late') return open('<title>Skip</title><script>setTimeout(() => location.replace("/links?skipped"), 30)</script><img src="/picture">')
    if (q.url === '/skip-loaded') return open('<title>Skip</title><script>onload = () => location.replace("/links?skipped")</script>x')
    if (q.url === '/form')
      return open(`<form method="post" action="http://${USER}:${PASS}@localhost:${port}/sent"><button>Send</button></form>`)
    if (q.url === '/late-picture') return open('<title>Late</title><img src="/picture">')
    if (q.url === '/picture') return void setTimeout(() => r.writeHead(404).end(), 700)
    if (q.url === '/slow') return void setTimeout(() => open('<title>Slow</title>slow'), 1500)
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
  other = createServer((q, r) => {
    otherAsked.push(q.headers.authorization ?? '')
    r.writeHead(401, { 'www-authenticate': 'Basic realm="other"' }).end('no')
  })
  await new Promise<void>((done) => other.listen(0, '127.0.0.1', () => done()))
  otherPort = (other.address() as AddressInfo).port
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
    // The last: after a crash while quitting, macOS holds the next start behind its "reopen windows?" question.
    args: ['--use-mock-keychain', '--password-store=basic', OFFLINE, join(__dirname, '..', 'out', 'main', 'index.js'), '-ApplePersistenceIgnoreState', 'YES'],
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
  other?.closeAllConnections()
  other?.close()
  // The browsers the app closed can still be writing for a moment (rmSync's own retries do not cover that).
  await expect(() => {
    for (const d of [dataDir, projectDir]) if (d) rmSync(d, { recursive: true, force: true })
  }).toPass({ timeout: 20_000 })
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
  const went = (): Promise<string[]> => app.evaluate(() => (globalThis as unknown as { went: string[] }).went)
  // What only may be one goes nowhere by itself, and the person is told.
  const bar = window.locator('.browser-bar[role="alert"]:visible')
  for (const typed of [`open ${USER}:${PASS}@server please`, `${USER}:my ${PASS}@server`, `${USER}:12345/${PASS}@server`, `CORP/${USER}:${PASS}@`]) {
    await go(typed)
    await expect(bar).toContainText('Not searched')
  }
  await window.waitForTimeout(1500)
  expect((await went()).filter((u) => u.includes('google'))).toEqual([])
  // Other words go as they were typed, once the person says so.
  await go('npm:react@18')
  await bar.getByRole('button', { name: 'Search Google Anyway' }).click()
  await expect.poll(async () => (await went()).filter((u) => u.includes('google'))).toEqual(['https://www.google.com/search?q=npm%3Areact%4018'])
  await expect(bar).toHaveCount(0)
  expect(leaks(await tool('browser_tabs'))).toBe(false)
  expect(leaks(await window.evaluate(async () => JSON.stringify(await window.cove.historySearch(''))))).toBe(false)
  expect(leaks(await window.evaluate(() => JSON.stringify({ ...localStorage })))).toBe(false)
})

test('X4: "Search Google for" in the page menu leaves out a login that is selected', async () => {
  // On our own page for a site that is not there; a search still failing from before would take its place.
  await expect(async () => {
    await go('http://localhost:1/not-there')
    await window.waitForTimeout(500)
    expect(await tool('browser_read_page')).toContain('localhost:1/not-there')
  }).toPass({ timeout: 20_000 })
  const label = (selectionText: string): Promise<string[]> =>
    app.evaluate(({ Menu, webContents }, words) => {
      const build = Menu.buildFromTemplate
      let labels: string[] = []
      Menu.buildFromTemplate = (t) => {
        labels = t.map((i) => String(i.label ?? ''))
        return { popup: () => undefined } as unknown as Electron.Menu
      }
      const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith('data:'))!
      wc.emit('context-menu', {}, { x: 9, y: 9, linkURL: '', srcURL: '', mediaType: 'none', selectionText: words, misspelledWord: '', dictionarySuggestions: [], isEditable: false, editFlags: {} })
      Menu.buildFromTemplate = build
      return labels
    }, selectionText)
  expect(await label('two words')).toContain('Search Google for “two words”')
  for (const [make] of HELD_FORMS) expect(leaks((await label(make(PASS, 'site.test', 'other.test'))).join()), make('PW', 'site.test', 'other.test')).toBe(false)
  expect(await label(`${USER}:${PASS}@`)).toEqual(['Copy'])
})

test('what the notice offers is safe for every form that is held back', async () => {
  test.setTimeout(180_000)
  const bar = window.locator('.browser-bar[role="alert"]:visible')
  const signIn = bar.getByRole('button', { name: 'Sign In' })
  let n = 0
  const pictured = new Set<string>()
  for (const [make, login] of HELD_FORMS) {
    const pass = `${PASS}-${++n}`
    const typed = make(pass, `localhost:${port}/any${n}`, `127.0.0.1:${otherPort}/any${n}`)
    asked = []
    await go(typed)
    await expect(bar, typed).toContainText('this looks like a name and password')
    // Nothing on it tells the person to type an address with it themselves.
    expect(await bar.innerText()).not.toMatch(/type/i)
    expect(await bar.innerText()).toContain('anyway keeps the words in your history')
    if (login) await expect(bar).toContainText(`http://localhost:${port} (not encrypted)`)
    else await expect(bar).not.toContainText('http')
    const picture = login ? 'sign-in-offered' : 'no-site-to-sign-in-to'
    if (!pictured.has(picture)) await shot(picture)
    pictured.add(picture)
    expect(await signIn.count(), typed).toBe(login ? 1 : 0)
    if (login) {
      await signIn.click()
      await expect.poll(() => asked.filter((a) => a.url === `/any${n}`).at(-1)?.login, typed).toBe(login(pass))
      await expect(bar).toHaveCount(0)
      await expect.poll(() => tool('browser_read_page'), typed).toContain(`/any${n}`)
      await expect(window.locator('.browser-address:visible')).toHaveValue(`http://localhost:${port}/any${n}`)
    } else await bar.getByRole('button', { name: 'Close' }).click()
    for (const name of ['browser_tabs', 'browser_read_page', 'browser_network', 'browser_console'])
      expect(leaks(await tool(name)), `${name}: ${typed}`).toBe(false)
  }
  await window.waitForTimeout(1500)
  expect(leaks(await window.evaluate(async () => JSON.stringify(await window.cove.historySearch(''))))).toBe(false)
  expect(leaks(await window.evaluate(() => JSON.stringify({ ...localStorage })))).toBe(false)
  const went = await app.evaluate(() => (globalThis as unknown as { went: string[] }).went)
  expect(went.filter((u) => u.includes('google') && leaks(u))).toEqual([])
})

test('a login never goes to the site named after it in the words', async () => {
  test.setTimeout(120_000)
  const bar = window.locator('.browser-bar[role="alert"]:visible')
  const forms = HELD_FORMS.map(([make]) => make).filter((make) => make('p', 'a', 'OTHER').includes('OTHER'))
  expect(forms.length).toBeGreaterThan(8)
  const got: string[] = []
  for (const [i, make] of forms.entries()) {
    otherAsked = []
    asked = []
    await go(make(PASS, `localhost:${port}/ask${i}`, `127.0.0.1:${otherPort}/ask${i}`))
    await window.waitForTimeout(400)
    // What a person in a hurry does.
    const signIn = bar.getByRole('button', { name: 'Sign In' })
    if (await signIn.count()) await signIn.click()
    await window.waitForTimeout(600)
    if (otherAsked.length || asked.length) got.push(make('PW', 'SITE', 'OTHER'))
    if (await bar.count()) await bar.getByRole('button', { name: 'Close' }).click()
  }
  expect(got).toEqual([])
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

  test('a tab we did not open stays as it is: the agent gets the page in a tab of its own', async () => {
    await tool('browser_navigate', { url: `http://localhost:${port}/links` }, chat)
    await tool('browser_click', { text: 'new tab' }, chat)
    await window.waitForTimeout(1000)
    const tabs = async (): Promise<string[]> =>
      (await tool('browser_tabs', {}, chat)).replace(/\\n/g, '\n').split('\n').filter((l) => /^\d+: /.test(l))
    const before = await tabs()
    const index = before.findIndex((l) => l.includes('/beside'))
    expect(await tool('browser_switch_tab', { index }, chat)).toContain('a tab of its own for you')
    const after = await tabs()
    expect(after).toHaveLength(before.length + 1)
    expect(after[index]).toContain('/beside')
    expect(after[index]).not.toContain('yours')
    expect(after.at(-1)).toMatch(/\/beside.*yours/)
    // Chosen again, the agent goes back to the tab it has: no other copy, and the page is not asked for again.
    asked = []
    expect(await tool('browser_switch_tab', { index }, chat)).toContain('a tab of its own for you')
    expect(await tabs()).toEqual(after)
    expect(asked.filter((a) => a.url === '/beside')).toEqual([])
    // Asked of the page in every way a script could spell it: there is nothing to spell.
    expect(await inPage()).toContain('0/0/1')
    expect(await tool('browser_evaluate', { expression: '"pw " + new URL(document.URL).password.split("").join(" ") + " end"' }, chat)).toContain('pw  end')
    expect(await tool('browser_read_page', {}, chat)).toContain('signed in')
  })

  test('the answer to a form sent to such an address is not loaded again, and not shown', async () => {
    await tool('browser_navigate', { url: `http://localhost:${port}/form` }, chat)
    asked = []
    await tool('browser_click', { text: 'Send' }, chat)
    await window.waitForTimeout(1000)
    for (const name of ['browser_read_page', 'browser_screenshot']) {
      const said = await tool(name, {}, chat)
      expect(said).toContain('The form was sent')
      expect(leaks(said)).toBe(false)
    }
    expect(asked.filter((a) => a.url === '/sent' && a.login).map((a) => a.method)).toEqual(['POST'])
    await tool('browser_navigate', { url: `http://localhost:${port}/after-form` }, chat)
    expect(await tool('browser_read_page', {}, chat)).toContain('signed in')
    expect(await inPage()).toContain('0/0/')
  })

  for (const how of ['same tab', 'new tab', 'alert'])
    test(`X2: what a page with a login says of itself is written down nowhere (${how})`, async () => {
      // Where another tab's words are kept already.
      await tool('browser_open_tab', { url: `http://localhost:${port}/telling-links` }, chat)
      const spelled = [' ', '.'].map((by) => [...PASS].join(by))
      const all = async (): Promise<void> => {
        for (const [name, args] of [['browser_console', {}], ['browser_network', {}], ['browser_tabs', {}], ['browser_evaluate', { expression: '1' }]] as const) {
          const said = await tool(name, args, chat)
          expect(leaks(said) || spelled.some((x) => said.includes(x)), `${name}: ${said}`).toBe(false)
        }
      }
      asked = []
      const said = await tool('browser_click', { text: how === 'alert' ? 'tells?alert link' : how === 'new tab' ? 'tells tab' : 'tells link' }, chat)
      expect(leaks(said), said).toBe(false)
      if (how === 'new tab') {
        await window.waitForTimeout(600)
        const rows = (await tool('browser_tabs', {}, chat)).replace(/\\n/g, '\n').split('\n').filter((l) => /^\d+: /.test(l))
        await tool('browser_switch_tab', { index: rows.findLastIndex((l) => l.includes('/tells')) }, chat)
      }
      // At once, when it is left, and when its last request is answered after that.
      for (let i = 0; i < 4; i++) await all()
      await tool('browser_navigate', { url: `http://localhost:${port}/links` }, chat)
      await all()
      await window.waitForTimeout(1500)
      await all()
      // The page did say it; and an ordinary page is written down as before.
      expect(asked.some((a) => a.url.includes(`${USER}%3A${PASS}`))).toBe(true)
      await tool('browser_evaluate', { expression: 'console.log("ordinary words")' }, chat)
      expect(await tool('browser_console', {}, chat)).toContain('ordinary words')
      expect(await tool('browser_network', {}, chat)).toContain('/links')
    })

  for (const path of ['skip', 'skip-late', 'skip-loaded'])
    test(`X3: browser_navigate goes on with a page that moves on by script (/${path})`, async () => {
      const from = Date.now()
      await tool('browser_navigate', { url: `http://localhost:${port}/${path}` }, chat)
      expect(Date.now() - from).toBeLessThan(5000)
      await expect.poll(() => tool('browser_evaluate', { expression: 'location.href' }, chat)).toContain('/links?skipped')
    })

  test('browser_navigate waits for its own page when the one before is still loading', async () => {
    await tool('browser_navigate', { url: `http://localhost:${port}/links` }, chat)
    // Loaded in 700 ms, while the next one takes 1500 to begin.
    await tool('browser_evaluate', { expression: 'void (location.href = "/late-picture")' }, chat)
    await window.waitForTimeout(250)
    await tool('browser_navigate', { url: `http://localhost:${port}/slow` }, chat)
    expect(await tool('browser_evaluate', { expression: 'location.pathname' }, chat)).toContain('/slow')
  })

  test('words are hidden from no one: not a name in an address, nor a guess at a password', async () => {
    await tool('browser_navigate', { url: `http://studio-name@localhost:${port}/links` }, chat)
    await nav('/one')
    const list = JSON.stringify(['123456', 'studio-name', 'qwerty-Password-1'])
    for (const c of [chat, ids[1]]) {
      const said = await tool('browser_evaluate', { expression: `${list}.join(" | ")` }, c)
      expect(said).toContain('123456 | studio-name | qwerty-Password-1')
    }
  })
})

test('none of our own files hold it', () => {
  const found = readdirSync(dataDir)
    .filter((f) => statSync(join(dataDir, f)).isFile())
    .filter((f) => leaks(readFileSync(join(dataDir, f), 'latin1')))
  expect(found).toEqual([])
})
