import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'http'
import type { AddressInfo } from 'net'
import { tmpdir } from 'os'
import { join } from 'path'
import { NO_KEYCHAIN, NO_REOPEN, OFFLINE, standIn } from './stand-in'

/**
 * Where the address of a page behind a browser sign-in goes in the real window: the address history, the
 * new-tab page, saved tabs, files on disk (the second security review, R1 and R2), and what the person is told
 * (R3). Invented logins on loopback only. AUTH_SHOTS=<dir> keeps pictures, light and dark.
 */
const SHOTS = process.env.AUTH_SHOTS
const USER = 'local-user'
const PASS = 'local-test-password'
const HEADER = 'Basic ' + Buffer.from(`${USER}:${PASS}`).toString('base64')
const SHUT = 'you get nothing from the browser'
let app: ElectronApplication, window: Page, site: Server, fake: ReturnType<typeof standIn>
let base = '',
  elsewhere = '',
  data = '',
  project = '',
  mcp = '',
  ws = '',
  chat = '',
  hits: string[] = [],
  /** Which site got a login, by its host. */
  logins: string[] = [],
  /** The site asks for a sign-in on its front page too, where a tab of it comes back. */
  frontLocked = false

const type = async (address: string): Promise<void> => {
  const bar = window.locator('.browser-address:visible')
  await bar.click()
  await bar.fill(address)
  await bar.press('Enter')
}
/** The address of the page on screen, asked of the page. */
const shown = (): Promise<string> =>
  app.evaluate(({ BrowserWindow }) => {
    const views = BrowserWindow.getAllWindows().find((w) => !w.getParentWindow())!.contentView
      .children as Electron.WebContentsView[]
    return (
      views.filter((v) => v.webContents && v.getVisible() && /^http/.test(v.webContents.getURL())).at(-1)
        ?.webContents.getURL() ?? ''
    )
  })
const go = async (address: string): Promise<void> => {
  await type(address)
  await expect.poll(shown).toBe(address)
}
const promptPage = (): Page | undefined =>
  app.windows().find((p) => !p.isClosed() && p.url().includes('Browser%20sign-in'))
const signIn = async (): Promise<void> => {
  await expect.poll(() => !!promptPage()).toBe(true)
  const p = promptPage()!
  await p.getByLabel('Username', { exact: true }).fill(USER)
  await p.getByLabel('Password', { exact: true }).fill(PASS)
  await p.getByRole('button', { name: 'Sign in', exact: true }).click()
}
async function tool(name: string, args: object = {}, as = chat, token = ''): Promise<string> {
  const r = await fetch(`${mcp}?ws=${encodeURIComponent(ws)}&chat=${encodeURIComponent(as)}&k=${token}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
  })
  return r.text()
}
const history = (): Promise<string> =>
  window.evaluate(async () => JSON.stringify(await window.cove.historySearch('landing', 50)))
const stored = (): Promise<string> => window.evaluate(() => JSON.stringify({ ...localStorage }))
/** The app's own files: the database with its journal, and its logs. */
const files = (): string =>
  readdirSync(data)
    .filter((f) => /^cove\.db|\.log$/.test(f))
    .map((f) => readFileSync(join(data, f), 'latin1'))
    .join('')

/** `behind`: the page on screen, pictured before: it cannot be while another loads over it. */
async function shot(name: string, behind?: string): Promise<void> {
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => void (nativeTheme.themeSource = t), theme)
    await window.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
    await promptPage()?.emulateMedia({ colorScheme: theme })
    await window.waitForTimeout(400)
    const png = (await window.screenshot()).toString('base64')
    const size = await window.evaluate(() => ({ w: innerWidth, h: innerHeight }))
    // Each native view where the app has it, bottom first; a hidden window's own capture never answers.
    const places = await app.evaluate(({ BrowserWindow }) =>
      (BrowserWindow.getAllWindows()[0].contentView.children as Electron.WebContentsView[])
        .filter((v) => v.webContents && v.getVisible())
        .map((v) => ({ url: v.webContents.getURL(), b: v.getBounds() }))
    )
    const views: { x: number; y: number; w: number; h: number; png: string }[] = []
    for (const { url, b } of places) {
      const p = app.windows().find((w) => !w.isClosed() && w.url() === url)
      if (!p || b.x < 0 || b.y < 0 || b.x + 2 > size.w) continue
      // Our new-tab page cannot be pictured while another loads over it: left out, it is empty.
      if (url.startsWith('data:') && p !== promptPage()) continue
      const png =
        behind && p !== promptPage()
          ? behind
          : (await p.screenshot({ omitBackground: true, timeout: 8000 })).toString('base64')
      views.push({ x: b.x, y: b.y, w: b.width, h: b.height, png })
    }
    const json = join(SHOTS, `${name}-${theme}.json`)
    writeFileSync(json, JSON.stringify([{ x: 0, y: 0, ...size, png }, ...views]))
    execFileSync('python3', [
      join(__dirname, '../scripts/_compose-layers.py'),
      json,
      join(SHOTS, `${name}-${theme}.png`)
    ])
    rmSync(json)
  }
}

async function launch(urlFile: string): Promise<void> {
  app = await electron.launch({
    args: [join(__dirname, '../out/main/index.js'), OFFLINE, ...NO_KEYCHAIN, ...NO_REOPEN],
    env: {
      ...process.env,
      ...fake.env,
      COVE_USER_DATA: data,
      COVE_E2E_PROJECT: project,
      COVE_E2E_MCP_URL_FILE: urlFile,
      COVE_E2E_QUIET: '1',
      NODE_ENV: 'production'
    }
  })
}

/** How long the hostile page's slow address takes: the time its question is up before it goes on. */
const SLOW = SHOTS ? 15_000 : 2500
/**
 * A page of evil.localhost that asks for a sign-in while it tries to have bank.localhost named beside the question.
 * Its title says bank.localhost all the while.
 */
const EVIL: Record<string, (bank: string) => string> = {
  none: () => '',
  'a slow redirect that hangs': (bank) => `on(100, () => go('/late?to=${bank}/hang')); on(500, ask)`,
  'a slow redirect that loads': (bank) => `on(100, () => go('/late?to=${bank}/landing')); on(500, ask)`,
  'a blob: page': () =>
    `on(300, () => go(URL.createObjectURL(new Blob(['<title>bank.localhost</title><h1>Bank</h1><script>fetch("' + location.origin + '/askme")<\\/script>'], { type: 'text/html' }))))`,
  'its own picture': () => `ask()`,
  'its own frame': () => `frame({ src: '/askme' })`,
  'an about:blank frame': () => `frame({}).contentWindow.eval('fetch("' + location.origin + '/askme")')`,
  'a data: frame': () =>
    `frame({ src: 'data:text/html,' + encodeURIComponent('<script>location.href="' + location.origin + '/askme"<\\/script>') })`,
  'about:blank after asking': () => `ask(); on(${SLOW}, () => go('about:blank'))`,
  'two questions in a row': () => `ask(); on(300, () => ask('two'))`,
  'its question, then one of the bank': (bank) => `ask(); on(${SLOW}, () => go('${bank}/askme?bank'))`
}
/** On its way to the bank, whose question is up then: takes that question down again (F1b). */
const TAKES_DOWN: Record<string, (bank: string) => string> = {
  'takes the bank down by another load': (bank) => `on(100, () => go('${bank}/askme?bank')); on(2500, () => go('/hang'))`,
  'takes the bank down by a stop': (bank) => `on(100, () => go('${bank}/askme?bank')); on(2500, () => window.stop())`,
  'takes the bank down again and again': (bank) =>
    `let n = 0; const round = () => { if (n++ > 2) return; go('${bank}/askme?bank'); on(1200, () => { go('/hang'); on(300, round) }) }; on(100, round)`
}
function hostile(q: IncomingMessage, r: ServerResponse, path: string): boolean {
  const query = new URL(q.url ?? '', base).searchParams
  if (path === '/hang') return true
  if (path === '/late') setTimeout(() => r.writeHead(302, { Location: query.get('to')! }).end(), SLOW)
  else if (path === '/askme') {
    if (q.headers.authorization) r.writeHead(200, { 'content-type': 'text/html' }).end('ok')
    else r.writeHead(401, { 'WWW-Authenticate': `Basic realm="${query.get('realm') ?? 'one'}"`, 'access-control-allow-origin': '*' }).end('no')
  } else if (path === '/evil')
    r.writeHead(200, { 'content-type': 'text/html' }).end(
      `<!doctype html><title>bank.localhost</title><body style="font:16px/1.6 -apple-system,sans-serif;margin:40px;color:#223;background:#fff"><h1>Your bank</h1><p>Sign in to go on.</p><script>
      const on = (ms, f) => setTimeout(f, ms), go = (to) => { location.href = to }
      const ask = (realm = 'one') => { new Image().src = '/askme?realm=' + realm }
      const frame = (o) => { const f = Object.assign(document.createElement('iframe'), o); document.body.append(f); return f }
      setInterval(() => { document.title = 'bank.localhost' + ' '.repeat(Date.now() % 2) }, 100)
      ${{ ...EVIL, ...TAKES_DOWN }[query.get('k')!](`http://bank.localhost:${new URL(base).port}`)}</script>`
    )
  else return false
  return true
}

test.describe.configure({ timeout: 40_000 })
test.beforeEach(async () => {
  fake = standIn()
  frontLocked = false
  logins = []
  site = createServer((q, r) => {
    const path = q.url?.split('?')[0]
    hits.push(q.url ?? '')
    if (q.headers.authorization) logins.push((q.headers.host ?? '').split(':')[0])
    if (hostile(q, r, path ?? '')) return
    const html = { 'content-type': 'text/html', 'cache-control': 'no-store' }
    if (path === '/file' || path === '/never') {
      if (q.headers.authorization !== HEADER) {
        r.writeHead(401, { 'WWW-Authenticate': 'Basic realm="r"' })
        return void r.end('no')
      }
      if (path === '/never') return // Never answered: the person stops it.
      r.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="report.bin"' })
      return void r.end('made-up')
    }
    if (path === '/sent-on') return void r.writeHead(302, { Location: `http://sub.localhost:${new URL(base).port}/links?other` }).end()
    if ((frontLocked && path === '/') || path === '/hop' || path === '/links' || path === '/in-host') {
      if (q.headers.authorization !== HEADER) {
        r.writeHead(401, { 'WWW-Authenticate': 'Basic realm="r"' })
        return void r.end('no')
      }
      if (path === '/hop') return void r.writeHead(302, { Location: `${elsewhere}/landing?p=${PASS}` }).end()
      if (path === '/in-host')
        return void r.writeHead(302, { Location: `${elsewhere.replace('//', `//${PASS}.`)}/landing` }).end()
      r.writeHead(200, html)
      return void r.end(
        '<!doctype html><title>Team reports</title><body style="font:16px/1.6 -apple-system,sans-serif;margin:40px;color:#223;background:#fff"><h1>Team reports</h1><p>Weekly numbers for the studio, ready to read.</p>'
      )
    }
    if (path === '/favicon.ico') return void r.writeHead(404).end()
    r.writeHead(200, html)
    r.end(`<!doctype html><title>Landing ${q.url}</title><h1>Landing</h1>`)
  })
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', r))
  const { port } = site.address() as AddressInfo
  base = `http://127.0.0.1:${port}`
  elsewhere = `http://localhost:${port}`
  data = mkdtempSync(join(tmpdir(), 'auth-window-'))
  project = mkdtempSync(join(tmpdir(), 'auth-window-project-'))
  writeFileSync(join(project, 'README.md'), '# Local authentication test\n')
  const urlFile = join(data, 'mcp-url.txt')
  await launch(urlFile)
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
    // In front, as far as the app knows: in a window left behind, pages are taken out (focus guard).
    w.isFocused = () => true
    // The Mac's own menu is not shown; what it was given is kept.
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
test.afterEach(async () => {
  await app?.close()
  site?.close()
  // An agent's program the app started may still be writing in its made-up home.
  await expect(() => fake?.remove()).toPass({ timeout: 15_000 })
  for (const d of [data, project]) if (d) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
})

test('R1: a closed address is in neither the history, the new-tab page nor a file, and Back cannot reach it', async () => {
  await type(base + '/hop')
  await signIn()
  await expect.poll(shown).toBe(`${elsewhere}/landing?p=${PASS}`)
  // The person still reads in the bar where they are; nothing keeps it.
  await expect(window.locator('.browser-address:visible')).toHaveValue(new RegExp(`^${elsewhere}/?$`))
  await go(`${elsewhere}/landing?clean`)
  // The password itself is forgotten by now: nothing is left to scrub with.
  await window.waitForTimeout(1500)
  await expect(window.locator('button[aria-label="Back"]:visible, button[title^="Back"]:visible').first()).toBeDisabled()
  // Typed again, that address is still closed.
  await type(`${elsewhere}/landing?p=${PASS}`)
  await expect.poll(shown).toBe(`${elsewhere}/landing?p=${PASS}`)
  await window.waitForTimeout(1200)
  expect(await tool('browser_read_page')).toContain(SHUT)
  await go(`${elsewhere}/landing?clean`)
  await window.waitForTimeout(500)
  const kept = await history()
  expect(kept).toContain('/landing?clean')
  expect(kept).not.toContain('landing?p=')
  expect(kept).not.toContain(PASS)
  expect(await tool('browser_open_tab')).toContain('Opened tab')
  let page = ''
  await expect
    .poll(async () => (page = await tool('browser_read_page')).includes('UNTRUSTED CONTENT'))
    .toBe(true)
  // The person's list is drawn by the window (NewTabPage.tsx); the page itself, which an agent reads, has none of it.
  expect(page).not.toContain('landing')
  expect(page).not.toContain(PASS)
  await expect(window.locator('[data-testid="new-tab"]:visible')).toBeVisible()
  const listed = JSON.stringify(await window.evaluate(() => window.cove.historySearch('')))
  expect(listed).toContain('/landing?clean')
  expect(listed).not.toContain('landing?p=')
  expect(listed).not.toContain(PASS)
  expect(await tool('browser_tabs')).not.toContain(PASS)
  expect(await stored()).not.toContain(PASS)
  expect(files()).not.toContain(PASS)
})

for (const [label, kind] of [
  ['Open Link in New Tab', 'link'],
  ['Open Image in New Tab', 'image']
])
  test(`R2: ${label} on a closed page opens a closed tab`, async () => {
    await type(base + '/links')
    await signIn()
    await expect.poll(shown).toBe(base + '/links')
    const to = `${elsewhere}/landing?p=${PASS}`
    await app.evaluate(
      ({ webContents }, { at, to, kind, label }) => {
        const wc = webContents.getAllWebContents().find((w) => w.getURL() === at)!
        const image = kind === 'image'
        wc.emit('context-menu', {}, {
          x: 10,
          y: 10,
          linkURL: image ? '' : to,
          srcURL: image ? to : '',
          mediaType: image ? 'image' : 'none',
          selectionText: '',
          misspelledWord: '',
          dictionarySuggestions: [],
          isEditable: false,
          editFlags: {}
        })
        const menu = (globalThis as unknown as { menu: Electron.Menu }).menu
        ;(menu.items.find((i) => i.label === label) as unknown as { click(): void }).click()
      },
      { at: base + '/links', to, kind, label }
    )
    const tabs = window.locator('.cbt-tab:visible')
    await expect(tabs).toHaveCount(2)
    expect(await stored()).not.toContain(PASS)
    // The person looks at it, then closes the page that signed in.
    await tabs.nth(1).click()
    await expect.poll(shown).toBe(to)
    await tabs.nth(0).hover()
    await tabs.nth(0).locator('.cbt-tab-x').click()
    await expect(tabs).toHaveCount(1)
    await window.waitForTimeout(1500)
    for (const [name, args] of [
      ['browser_evaluate', { expression: 'location.href' }],
      ['browser_read_page', {}],
      ['browser_tabs', {}]
    ] as [string, object][]) {
      const said = await tool(name, args)
      expect(said).not.toContain(PASS)
      expect(said).toContain(SHUT)
    }
    expect(await stored()).not.toContain(PASS)
    expect(await history()).not.toContain(PASS)
    expect(files()).not.toContain(PASS)
  })

test('R3: the person is told before signing in and while the page is open', async () => {
  await type(base + '/links')
  await expect.poll(() => !!promptPage()).toBe(true)
  await expect(promptPage()!.getByRole('dialog')).toContainText('until Superagent restarts')
  // Whose site it is and both buttons are in sight, also in a pane this low.
  for (const size of [[1500, 900], [940, 760]] as const) {
    await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), size)
    await window.waitForTimeout(600)
    await expect(promptPage()!.locator('.origin')).toBeInViewport({ ratio: 1 })
    for (const name of ['Username', 'Password'])
      await expect(promptPage()!.getByLabel(name, { exact: true })).toBeInViewport({ ratio: 1 })
    for (const name of ['Cancel', 'Sign in'])
      await expect(promptPage()!.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 })
    await shot(size[0] === 1500 ? 'prompt-wide' : 'prompt-narrow')
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1500, 900))
  await signIn()
  await expect.poll(shown).toBe(base + '/links')
  const notice = window.locator('.browser-bar[role="status"]:visible')
  await expect(notice).toContainText('Agents can’t see this site')
  await expect(notice).toContainText('until Superagent restarts')
  await expect(notice).toContainText('may still show agents what the site saved')
  await shot('closed-wide')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(940, 760))
  await window.waitForTimeout(600)
  await shot('closed-narrow')
  await go(`${elsewhere}/landing?clean`)
  await expect(notice).toHaveCount(0)
})

/** Pages and phone-sized copies whose address has this in it. */
const pagesAt = (part: string): Promise<number> =>
  app.evaluate(({ webContents }, x) => webContents.getAllWebContents().filter((w) => w.getURL().includes(x)).length, part)
/** "Both", as the person left it: the copy is on screen from the start and stays there. */
async function both(): Promise<void> {
  await go(`${elsewhere}/landing?first`)
  await window.evaluate((id) => localStorage.setItem(`viewport:${id}`, 'both'), `${ws}::${chat}`)
  // Out and in again: the pane reads its view when it is opened.
  await window.click('.toolbar-btn[data-tab="browser"]:visible')
  await expect(window.locator('.browser-address:visible')).toHaveCount(0)
  await window.click('.toolbar-btn[data-tab="browser"]:visible')
  await expect.poll(() => pagesAt('landing?first')).toBe(2)
}

for (const popup of [false, true])
  test(`V1: leaving a signed-in page frees the agent with the phone-sized copy on screen${popup ? ', and a window of the page open' : ''}`, async () => {
    await both()
    for (const round of [1, 2]) {
      await type(`${base}/links?${round}`)
      await signIn()
      await expect.poll(() => pagesAt(`/links?${round}`)).toBe(2)
      expect(await tool('browser_read_page')).toContain(SHUT)
      if (round === 1) await shot('both-signed-in')
      if (popup) {
        await app.evaluate(
          ({ webContents }, x) =>
            void webContents.getAllWebContents().find((w) => w.getURL().includes(x))!
              .executeJavaScript(`window.open('/links?window', 'w', 'width=300,height=300'); 1`, true),
          `/links?${round}`
        )
        await expect.poll(() => pagesAt('/links?window')).toBe(1)
      }
      await type(`${elsewhere}/landing?after${round}`)
      await expect.poll(() => pagesAt(`landing?after${round}`)).toBe(2)
      await expect(window.locator('.browser-bar[role="status"]:visible')).toHaveCount(0)
      await expect.poll(() => tool('browser_read_page')).toContain(`/landing?after${round}`)
      expect(await pagesAt('/links')).toBe(0)
    }
    await shot('both-left')
  })

for (const stage of ['signed in', 'still asking'])
  test(`V2: the pane's own ✕ closes a page that shuts agents out (${stage})`, async () => {
    // Nothing is thrown away when nobody is shut out.
    await go(`${elsewhere}/landing?kept`)
    const cross = window.locator('.browser-close-btn:visible')
    const open = (): Promise<void> => window.click('.toolbar-btn[data-tab="browser"]:visible')
    await cross.click()
    await expect(cross).toHaveCount(0)
    expect(await pagesAt('landing?kept')).toBe(1)
    await open()
    await type(base + '/links')
    if (stage === 'signed in') {
      await signIn()
      await expect.poll(shown).toBe(base + '/links')
    } else await expect.poll(() => !!promptPage()).toBe(true)
    expect(await tool('browser_read_page')).toContain(stage === 'signed in' ? SHUT : 'waiting for a browser sign-in')
    await cross.click()
    await expect.poll(() => pagesAt('/links')).toBe(0)
    await expect.poll(() => !!promptPage()).toBe(false)
    // Y3: nothing is open, and that is said at once.
    for (const [name, args] of [['browser_read_page', {}], ['browser_evaluate', { expression: '1' }], ['browser_screenshot', {}], ['browser_click', { text: 'x' }], ['browser_hover', { text: 'x' }], ['browser_type', { text: 'x' }], ['browser_scroll', { direction: 'down' }], ['browser_select_option', { text: 'x', options: ['y'] }], ['browser_wait_for', { text: 'x', timeoutMs: 3000 }]] as const) {
      const from = Date.now()
      expect(await tool(name, args), name).toContain('No page is open in this tab')
      expect(Date.now() - from, name).toBeLessThan(4000)
    }
    // The agent goes on, and the person gets the pane back.
    expect(await tool('browser_navigate', { url: `${elsewhere}/landing?agent` })).not.toContain(SHUT)
    await expect.poll(shown).toBe(`${elsewhere}/landing?agent`)
    expect(await tool('browser_read_page')).toContain('/landing?agent')
    expect(await history()).not.toContain('/links')
  })

const cross = () => window.locator('.browser-close-btn:visible')
const tab = (label: string) => window.locator('.cbt-tab:visible', { hasText: label })
const newTab = (): Promise<void> => window.locator('button[aria-label="New tab"]:visible').first().click()
const openPane = (): Promise<void> => window.click('.toolbar-btn[data-tab="browser"]:visible')

test('Y1: the pane opened again, or the app started again, asks for no sign-in until its tab is chosen', async () => {
  test.setTimeout(90_000)
  frontLocked = true
  await go(`${elsewhere}/landing?first`)
  await newTab()
  await type(base + '/links?signed')
  await signIn()
  await expect.poll(shown).toBe(base + '/links?signed')
  await newTab()
  await type(base + '/hop?asking')
  // Signed in already: the browser answers for this one by itself, so it is closed to agents as well.
  await expect.poll(() => hits.some((u) => u === '/hop?asking')).toBe(true)
  await expect(window.locator('.cbt-tab:visible')).toHaveCount(3)
  await window.waitForTimeout(800)
  await cross().click()
  await expect(cross()).toHaveCount(0)
  const quiet = async (): Promise<void> => {
    await expect.poll(shown).toBe(`${elsewhere}/landing?first`)
    await window.waitForTimeout(1500)
    expect(hits.filter((u) => u !== '/landing?first' && u !== '/favicon.ico')).toEqual([])
    expect(!!promptPage()).toBe(false)
    expect(await tool('browser_read_page')).toContain('/landing?first')
    // Each still says whose it is, to the person and to the agent.
    await expect(tab('127.0.0.1')).toHaveCount(2)
    expect(await tool('browser_tabs')).toContain('127.0.0.1')
  }
  hits = []
  await openPane()
  await quiet()
  await shot('opened-again')
  // Saved like that, too: the app started again.
  await window.waitForTimeout(1200)
  await app.close()
  hits = []
  const urlFile = join(data, 'mcp-url-2.txt')
  await launch(urlFile)
  window = await app.firstWindow()
  await window.waitForSelector('.sidebar', { timeout: 20_000 })
  await expect.poll(() => existsSync(urlFile)).toBe(true)
  mcp = readFileSync(urlFile, 'utf8')
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]
    w.setContentSize(1500, 900)
    w.isFocused = () => true
  })
  await window.click('.sidebar-item:has-text("e2e-project")')
  if (!(await cross().count())) await openPane().catch(() => undefined)
  await quiet()
  // The person goes there: asked, in sight.
  await tab('127.0.0.1').first().click()
  await expect.poll(() => !!promptPage()).toBe(true)
  expect(await tool('browser_read_page')).toContain('waiting for a browser sign-in')
  await signIn()
  await expect(window.locator('.browser-bar[role="status"]:visible')).toContainText('Agents can’t see this site')
})

test('Y2: the pane has its ✕ on whichever tab is left, and it frees the agent', async () => {
  await go(`${elsewhere}/landing?first`)
  await newTab()
  await expect(cross()).toHaveCount(1)
  await type(base + '/links')
  await signIn()
  await expect.poll(shown).toBe(base + '/links')
  await window.locator('.cbt-tab:visible').first().getByRole('button', { name: 'Close tab' }).click()
  await expect(window.locator('.cbt-tab:visible')).toHaveCount(1)
  await expect.poll(shown).toBe(base + '/links')
  expect(await tool('browser_read_page')).toContain(SHUT)
  // Its site's name, never the page's own title, for the person and for the agent.
  await expect(tab('127.0.0.1')).toHaveCount(1)
  await expect(tab('Team reports')).toHaveCount(0)
  expect(await tool('browser_tabs')).not.toContain('Team reports')
  await shot('renamed-tab')
  await cross().click()
  await expect(cross()).toHaveCount(0)
  await expect.poll(() => pagesAt('/links')).toBe(0)
  expect(await tool('browser_navigate', { url: `${elsewhere}/landing?agent` })).toContain('/landing?agent')
  expect(await tool('browser_read_page')).toContain('/landing?agent')
})

test('an added tab that asks for a sign-in shows the address typed, and keeps only the site', async () => {
  const bar = window.locator('.browser-address:visible')
  const site = `127.0.0.1:${new URL(base).port}`
  /** What the bar said at any moment, read every frame. */
  const watch = (): Promise<void> =>
    window.evaluate(() => {
      const seen = ((window as unknown as { seen: string[] }).seen = [] as string[])
      const look = (): void => {
        const said = [...document.querySelectorAll<HTMLInputElement>('.browser-address, .cbt-tab')].map((e) => e.value ?? e.textContent ?? '').join(' | ')
        if (seen.at(-1) !== said) seen.push(said)
        requestAnimationFrame(look)
      }
      look()
    })
  await go(`${elsewhere}/landing?first`)
  await newTab()
  // Our new-tab page is there: the one a moment after the tab.
  await window.waitForTimeout(1200)
  await watch()
  await type(`${base}/links?typed`)
  await expect.poll(() => !!promptPage()).toBe(true)
  await window.waitForTimeout(800)
  await expect(bar).toHaveValue(`${base}/links?typed`)
  await expect(tab('127.0.0.1')).toHaveCount(1)
  await shot('added-tab-asks')
  // Kept, and told to agents: the site and no more.
  const kept = await window.evaluate(() => JSON.stringify(Object.entries({ ...localStorage }).filter(([k]) => k.startsWith('browserTabs:'))))
  expect(kept).toContain(`${site}/`)
  expect(kept).not.toMatch(/data:|links/)
  expect(await tool('browser_tabs')).not.toMatch(/data:text|links\?typed/)
  await signIn()
  await expect.poll(shown).toBe(`${base}/links?typed`)
  await expect(tab('127.0.0.1')).toHaveCount(1)
  // Not for one frame, also between the answer and the page.
  expect((await window.evaluate(() => (window as unknown as { seen: string[] }).seen)).filter((s) => s.includes('data:'))).toEqual([])
  // Closed and chosen again, it asks; the bar says whose it is.
  frontLocked = true
  await window.locator('.cbt-tab:visible').first().click()
  await cross().click()
  await expect(cross()).toHaveCount(0)
  await window.waitForTimeout(1500)
  await openPane()
  await tab('127.0.0.1').click()
  await expect.poll(() => !!promptPage()).toBe(true)
  await window.waitForTimeout(500)
  await expect(bar).toHaveValue(`${base}/`)
  await expect(tab('127.0.0.1')).toHaveCount(1)
})

/** A link in the signed-in page on screen, opened by the person. */
async function follow(way: 'new tab' | 'same tab', to: string): Promise<void> {
  await app.evaluate(
    ({ webContents }, { at, to, way }) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL() === at)!
      if (way === 'same tab')
        return void wc.executeJavaScript(`{ const a = document.createElement('a'); a.href = ${JSON.stringify(to)}; document.body.append(a); a.click() } 1`, true)
      wc.emit('context-menu', {}, { x: 9, y: 9, linkURL: to, srcURL: '', mediaType: 'none', selectionText: '', misspelledWord: '', dictionarySuggestions: [], isEditable: false, editFlags: {} })
      const menu = (globalThis as unknown as { menu: Electron.Menu }).menu
      ;(menu.items.find((i) => i.label === 'Open Link in New Tab') as unknown as { click(): void }).click()
    },
    { at: `${base}/links`, to, way }
  )
}
for (const way of ['new tab', 'same tab'] as const)
  for (const link of ['/links?other', '/sent-on'])
    test(`J1: a link from a signed-in page to another site that asks, ${way}, ${link}: ${link === '/sent-on' ? 'cancelled' : 'refused, then cancelled'}`, async () => {
      test.setTimeout(60_000)
      const bar = window.locator('.browser-address:visible')
      const on = window.locator('.cbt-tab.on:visible')
      const agents = async (): Promise<string> => (await tool('browser_tabs')) + (await tool('browser_read_page')) + (await history())
      /** The address saved of the tab on screen. */
      const saved = (): Promise<string> =>
        window.evaluate(() => {
          const [, v] = Object.entries({ ...localStorage }).find(([k]) => k.startsWith('browserTabs:'))!
          return (JSON.parse(v) as { initialUrl: string }[]).at(-1)!.initialUrl
        })
      const other = `sub.localhost:${new URL(base).port}`
      await type(`${base}/links`)
      await signIn()
      await expect.poll(shown).toBe(`${base}/links`)
      await expect(bar).toHaveValue(`${base}/`)
      // Sent on: the link itself names a third site.
      const first = (): Page | undefined => app.windows().find((w) => !w.isClosed() && w.url() === `${base}/links`)
      if (SHOTS) await expect.poll(() => !!first()).toBe(true)
      const behind = SHOTS ? (await first()!.screenshot()).toString('base64') : undefined
      await follow(way, link === '/sent-on' ? `${elsewhere}/sent-on` : `http://${other}/links?other`)
      if (way === 'new tab') {
        await expect(window.locator('.cbt-tab:visible')).toHaveCount(2)
        await window.locator('.cbt-tab:visible').nth(1).click()
      }
      // Soft: on an older version only these fail, so what is saved and told to agents is compared as well.
      const sameSite = async (kept: string): Promise<void> => {
        await expect.poll(() => !!promptPage()).toBe(true)
        // The window's own words, and the bar beside them.
        await expect(promptPage()!.locator('body')).toContainText(`http://${other}`)
        await expect.soft(bar).toHaveValue(`http://${other}/`, { timeout: 2000 })
        await expect.soft(on).toHaveText('sub.localhost', { timeout: 2000 })
        expect.soft(await on.getAttribute('title')).not.toContain('127.0.0.1')
        expect(await agents()).not.toContain('sub.localhost')
        expect(await saved()).toBe(kept)
      }
      // Nobody else is told where it goes: the site signed in to is all that is kept.
      await sameSite(`${base}/`)
      if (link === '/links?other') await shot(`asks-${way.replace(' ', '-')}`, behind)
      // A wrong password: asked again, and still the same site.
      if (link === '/links?other') {
        const p = promptPage()!
        await p.getByLabel('Username', { exact: true }).fill(USER)
        await p.getByLabel('Password', { exact: true }).fill('made-up-wrong')
        const before = hits.length
        await p.getByRole('button', { name: 'Sign in', exact: true }).click()
        await expect.poll(() => hits.length).toBeGreaterThan(before)
        await window.waitForTimeout(500)
        // A new tab has no page yet, so it goes by the site a password was sent to now, as before.
        await sameSite(way === 'new tab' ? `http://${other}/` : `${base}/`)
      }
      // Given up: the site's own answer is the page now, and the bar says so.
      await promptPage()!.getByRole('button', { name: 'Cancel', exact: true }).click()
      await expect.poll(() => !!promptPage()).toBe(false)
      await expect.poll(shown).toContain(`http://${other}/links`)
      await window.waitForTimeout(300)
      await expect(bar).toHaveValue(`http://${other}/`)
      await expect.soft(on).toHaveText('sub.localhost', { timeout: 2000 })
      expect(await agents()).not.toContain('sub.localhost')
      expect(await saved()).toBe(link === '/links?other' ? `http://${other}/` : `${base}/`)
      if (way === 'same tab') return
      // The page signed in to is as it was.
      await window.locator('.cbt-tab:visible').first().click()
      await expect(bar).toHaveValue(`${base}/`)
      await expect(on).toHaveText('127.0.0.1')
    })

/** The site each place names; the popup's is '' while there is none. */
const hostIn = (text: string): string => /https?:\/\/([^\s/:]+)/.exec(text)?.[1] ?? text
const asksFor = async (): Promise<string> => {
  const text = await promptPage()?.locator('.origin').textContent({ timeout: 500 }).catch(() => '')
  return text ? hostIn(text) : ''
}
/** Looks again and again: whenever the popup is up, bar and tab must name its site. Returns the sites it named. */
async function watchNames(ms: number): Promise<string[]> {
  const asked: string[] = []
  const wrong = new Set<string>()
  let looks = 0
  for (const end = Date.now() + ms; Date.now() < end; ) {
    const popup = await asksFor()
    const [bar, tab, tip] = await window.evaluate(() => {
      const shown = (q: string): HTMLElement | undefined =>
        [...document.querySelectorAll<HTMLElement>(q)].find((e) => e.offsetParent)
      const on = shown('.cbt-tab.on')
      return [(shown('.browser-address') as HTMLInputElement).value, on?.textContent?.trim() ?? '', on?.title ?? '']
    })
    // Changed while we looked: that look says nothing.
    if (!popup || (await asksFor()) !== popup) continue
    looks++
    if (asked.at(-1) !== popup) asked.push(popup)
    if (hostIn(bar) !== popup || tab !== popup || tip !== popup) wrong.add(`popup ${popup}, bar ${bar}, tab ${tab}, tip ${tip}`)
  }
  expect.soft([...wrong], 'bar, tab and popup name one site').toEqual([])
  expect(looks).toBeGreaterThan(2)
  return asked
}
for (const [way, kinds] of [
  ['typed', Object.keys(EVIL).filter((k) => k !== 'none')],
  ['by a link in a signed-in page', ['a slow redirect that hangs', 'a slow redirect that loads', 'a blob: page', 'its own picture']]
] as const)
  for (const kind of kinds)
    test(`K1, K2: a hostile page that asks, ${way}: ${kind}`, async () => {
      test.setTimeout(SHOTS ? 120_000 : 60_000)
      const evil = `http://evil.localhost:${new URL(base).port}/evil`
      const to = `${evil}?k=${encodeURIComponent(kind)}`
      let behind: string | undefined
      if (SHOTS) {
        await go(`${evil}?k=none`)
        const page = (): Page | undefined => app.windows().find((w) => !w.isClosed() && w.url() === `${evil}?k=none`)
        await expect.poll(() => !!page()).toBe(true)
        behind = (await page()!.screenshot()).toString('base64')
      }
      if (way === 'typed') await type(to)
      else {
        await type(`${base}/links`)
        await signIn()
        await expect.poll(shown).toBe(`${base}/links`)
        await expect(window.locator('.browser-bar[role="status"]:visible')).toHaveCount(1)
        await follow('same tab', to)
      }
      logins = []
      await expect.poll(asksFor).toBe('evil.localhost')
      if (SHOTS) await shot(`hostile-${way === 'typed' ? 'typed' : 'link'}-${kind.replace(/\W+/g, '-')}`, behind)
      // Nothing else on the window vouches for another site: the notice of the page before, the chat's header.
      await expect.soft(window.locator('.browser-bar[role="status"]:visible')).toHaveCount(0, { timeout: 1000 })
      await expect.soft(window.locator('.workspace-server.attached:visible')).toHaveCount(0, { timeout: 1000 })
      if (way !== 'typed') expect(await tool('browser_tabs')).not.toMatch(/evil|bank/)

      const goesOn = /redirect|after asking|then one of the bank/.test(kind)
      if (goesOn) {
        // Half typed when the page goes on: it must go nowhere, and no question of the first site stay.
        await promptPage()!.getByLabel('Password', { exact: true }).fill(PASS).catch(() => {})
        const asked = await watchNames(SLOW + 2500)
        const bank = kind === 'its question, then one of the bank'
        expect.soft(asked).toEqual(bank ? ['evil.localhost', 'bank.localhost'] : ['evil.localhost'])
        if (kind === 'a slow redirect that loads') expect(await shown()).toContain('bank.localhost')
        expect.soft(await asksFor()).toBe(bank ? 'bank.localhost' : '')
        // Whoever signs in now signs in to the site named, or nowhere.
        if (promptPage()) await signIn()
        await window.waitForTimeout(700)
        expect(new Set(logins)).toEqual(new Set(bank ? ['bank.localhost'] : []))
        return
      }
      await watchNames(1200)
      const two = kind === 'two questions in a row'
      await signIn()
      if (two) {
        await expect.poll(() => logins.length).toBe(1)
        await expect.poll(asksFor).toBe('evil.localhost')
        await watchNames(1000)
        await signIn()
      }
      await expect.poll(() => logins.length).toBeGreaterThan(two ? 1 : 0)
      expect(new Set(logins)).toEqual(new Set(['evil.localhost']))
      await expect.poll(() => !!promptPage()).toBe(false)
      // Over: the notice is back, for the page there is now.
      await expect(window.locator('.browser-bar[role="status"]:visible')).toHaveCount(1)
    })
/** The small window a page opened: what its bar and its title name, where the question lies, who has the keyboard. */
const small = (): Promise<{ bar: string; title: string; asksFrom: number; typedInPage: boolean } | null> =>
  app.evaluate(async ({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((w) => w.getParentWindow())
    if (!w) return null
    const [page, question] = w.contentView.children as Electron.WebContentsView[]
    let typedInPage = false
    const focus = page.webContents.focus
    page.webContents.focus = () => void (typedInPage = true)
    w.emit('focus')
    page.webContents.focus = focus
    const bar = await w.webContents.executeJavaScript("document.getElementById('name').textContent + document.getElementById('path').textContent")
    return { bar, title: w.getTitle(), asksFrom: question?.getBounds().y ?? -1, typedInPage }
  })
async function smallShot(name: string): Promise<void> {
  mkdirSync(SHOTS!, { recursive: true })
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => void (nativeTheme.themeSource = t), theme)
    for (const p of app.windows()) if (p !== window && !p.isClosed()) await p.emulateMedia({ colorScheme: theme })
    await window.waitForTimeout(600)
    const parts = await app.evaluate(async ({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((w) => w.getParentWindow())!
      const { width, height } = w.getContentBounds()
      const all = [{ x: 0, y: 0, w: width, h: height, png: (await w.webContents.capturePage()).toPNG().toString('base64') }]
      for (const v of w.contentView.children as Electron.WebContentsView[]) {
        const b = v.getBounds()
        all.push({ x: b.x, y: b.y, w: b.width, h: b.height, png: (await v.webContents.capturePage()).toPNG().toString('base64') })
      }
      return all
    })
    const json = join(SHOTS!, `${name}-${theme}.json`)
    writeFileSync(json, JSON.stringify(parts))
    execFileSync('python3', [join(__dirname, '../scripts/_compose-layers.py'), json, join(SHOTS!, `${name}-${theme}.png`)])
    rmSync(json)
  }
}
for (const kind of ['a slow redirect that hangs', 'a slow redirect that loads', 'a blob: page', 'its own picture'])
  test(`K1, K2: a hostile page in a small window of its own: ${kind}`, async () => {
    test.setTimeout(60_000)
    // As small as a page may ask for: the question must not cover the bar there either.
    const size = kind === 'a blob: page' ? 'width=320,height=400' : 'width=520,height=600'
    const { port } = new URL(base)
    const evil = `http://evil.localhost:${port}/evil`
    await go(`${evil}?k=none`)
    await app.evaluate(
      ({ webContents }, [at, to, size]) =>
        void webContents.getAllWebContents().find((w) => w.getURL() === at)!
          .executeJavaScript(`window.open(${JSON.stringify(to)}, 'w', '${size}'); 1`, true),
      [`${evil}?k=none`, `${evil}?k=${encodeURIComponent(kind)}`, size]
    )
    // Quiet test windows remain transparent and click-through when shown.
    await expect.poll(async () => !!(await small())).toBe(true)
    await app.evaluate(({ BrowserWindow, BaseWindow }) => {
      for (const w of BrowserWindow.getAllWindows()) if (w.getParentWindow()) BaseWindow.prototype.showInactive.call(w)
    })
    await expect.poll(asksFor).toBe('evil.localhost')
    if (SHOTS && !/redirect/.test(kind)) await smallShot(kind === 'a blob: page' ? 'hostile-smallest-window' : 'hostile-small-window')
    const wrong = new Set<string>()
    let looks = 0
    for (const end = Date.now() + (/redirect/.test(kind) ? SLOW + 1500 : 1200); Date.now() < end; ) {
      const asks = await asksFor()
      const now = await small()
      if (!asks || !now || (await asksFor()) !== asks) continue
      looks++
      if (now.bar !== `${asks}:${port}` || now.title !== now.bar || now.asksFrom !== 38 || now.typedInPage) wrong.add(JSON.stringify({ asks, ...now }))
    }
    expect.soft([...wrong], 'the bar names the site that asks, uncovered; keys do not go to the page').toEqual([])
    expect(looks).toBeGreaterThan(2)
    if (/redirect/.test(kind)) {
      expect(await asksFor()).toBe('')
      expect(logins).toEqual([])
      if (kind.endsWith('loads')) expect((await small())!.bar).toBe(`bank.localhost:${port}/landing`)
      return
    }
    await signIn()
    await expect.poll(() => logins).toEqual(['evil.localhost'])
    expect(await tool('browser_read_page')).toContain(SHUT)
  })
test('J1: a load that asks and is stopped: the bar matches the page still on screen', async () => {
  const bar = window.locator('.browser-address:visible')
  await type(`${base}/links`)
  await signIn()
  await expect.poll(shown).toBe(`${base}/links`)
  const other = `sub.localhost:${new URL(base).port}`
  await follow('same tab', `http://${other}/links?other`)
  await expect.poll(() => !!promptPage()).toBe(true)
  await expect(bar).toHaveValue(`http://${other}/`)
  await app.evaluate(({ webContents }, at) => webContents.getAllWebContents().find((w) => w.getURL() === at)!.stop(), `${base}/links`)
  await expect.poll(() => !!promptPage()).toBe(false)
  expect(await shown()).toBe(`${base}/links`)
  await expect(bar).toHaveValue(`${base}/`)
  await expect(window.locator('.cbt-tab.on:visible')).toHaveText('127.0.0.1')
})

test('words held back in the address bar leave a signed-in page and its notice alone', async () => {
  await type(`${base}/links`)
  await signIn()
  await expect.poll(shown).toBe(`${base}/links`)
  const notice = window.locator('.browser-bar[role="status"]:visible')
  const held = window.locator('.browser-bar[role="alert"]:visible')
  await expect(notice).toContainText('Agents can’t see this site')
  hits = []
  await type(`joe:my ${PASS}@localhost:${new URL(base).port}/landing?held`)
  await expect(held).toContainText('this looks like a name and password')
  await expect(notice).toContainText('Agents can’t see this site')
  expect(await shown()).toBe(`${base}/links`)
  expect(await tool('browser_read_page')).toContain(SHUT)
  await shot('held-over-a-closed-page')
  await held.getByRole('button', { name: 'Close' }).click()
  await expect(held).toHaveCount(0)
  await expect(notice).toHaveCount(1)
  // The page's own icon may be asked for late.
  expect(hits.filter((u) => u !== '/favicon.ico')).toEqual([])
  // Signed in with from there: another site, so another page, which is open to the agent.
  await type(`joe:my ${PASS}@localhost:${new URL(base).port}/landing?held`)
  await held.getByRole('button', { name: 'Sign In' }).click()
  await expect.poll(shown).toBe(`${elsewhere}/landing?held`)
  await expect(held).toHaveCount(0)
  expect(await stored()).not.toContain(PASS)
  expect(files()).not.toContain(PASS)
})

test('the first tab closed, then the pane closed and opened: the other tabs are still there', async () => {
  await go(`${elsewhere}/landing?one`)
  for (const x of ['two', 'three']) {
    await newTab()
    await go(`${elsewhere}/landing?${x}`)
  }
  const all = window.locator('.cbt-tab:visible')
  await all.first().hover()
  await all.first().getByRole('button', { name: 'Close tab' }).click()
  await expect(all).toHaveCount(2)
  await cross().click()
  await expect(cross()).toHaveCount(0)
  await openPane()
  await expect(all).toHaveCount(2)
  await expect(tab('landing?two')).toHaveCount(1)
  await expect(tab('landing?three')).toHaveCount(1)
  await tab('landing?three').click()
  await expect.poll(shown).toBe(`${elsewhere}/landing?three`)
})

/** Every way a page can read an address beside its own. */
const NEIGHBOURS = `JSON.stringify({
  entries: navigation.entries().map((e) => [e.url, e.getState()]),
  from: navigation.activation?.from?.url ?? null,
  referrer: document.referrer, opener: String(window.opener), ancestors: [...location.ancestorOrigins],
  frames: [...document.querySelectorAll('iframe')].map((f) => f.src), name: window.name, state: history.state,
  perf: performance.getEntries().map((e) => e.name), html: document.documentElement.outerHTML
})`

test('S1: a page opened after the closed one cannot read its address', async () => {
  await go(`${elsewhere}/landing?before`)
  await type(base + '/hop')
  await signIn()
  await expect.poll(shown).toBe(`${elsewhere}/landing?p=${PASS}`)
  await go(`${elsewhere}/landing?clean`)
  await expect.poll(() => tool('browser_read_page')).toContain('/landing?clean')
  const said = await tool('browser_evaluate', { expression: NEIGHBOURS })
  expect(said).toContain('landing?clean')
  expect(said).not.toContain(PASS)
  // It is a new page: nothing of the closed one, or from before it, is behind it.
  await expect(window.locator('button[aria-label="Back"]:visible, button[title^="Back"]:visible').first()).toBeDisabled()
})

test('S3: a download from the site, or a load that is stopped, leaves the page as it was', async () => {
  await type(base + '/links')
  await signIn()
  await expect.poll(shown).toBe(base + '/links')
  await go(`${elsewhere}/landing?clean`)
  await expect.poll(() => tool('browser_read_page')).toContain('/landing?clean')
  const notice = window.locator('.browser-bar[role="status"]:visible')
  await type(base + '/file')
  await signIn()
  await expect(window.getByText('report.bin').first()).toBeVisible()
  await expect.poll(() => tool('browser_read_page')).toContain('/landing?clean')
  await expect(notice).toHaveCount(0)
  await expect(window.locator('.browser-address:visible')).toHaveValue(`${elsewhere}/landing?clean`)
  // A fresh document of the page, then a load that never answers.
  await window.waitForTimeout(1500)
  await type(base + '/never')
  await expect.poll(() => tool('browser_read_page')).toContain('sign')
  await signIn()
  await expect.poll(() => tool('browser_read_page')).toContain(SHUT)
  await app.evaluate(({ webContents }) => {
    for (const w of webContents.getAllWebContents()) if (w.isLoadingMainFrame()) w.stop()
  })
  await expect.poll(() => tool('browser_read_page')).toContain('/landing?clean')
  await expect(notice).toHaveCount(0)
  // Reload is that page's own, and does not close it for good.
  await window.locator('button[aria-label="Reload"]:visible, button[title^="Reload"]:visible').first().click()
  await window.waitForTimeout(800)
  expect(await tool('browser_read_page')).toContain('/landing?clean')
})

test('S3: the error page of a closed site stays closed', async () => {
  await type(base + '/links')
  await signIn()
  await expect.poll(shown).toBe(base + '/links')
  await go(`${elsewhere}/landing?clean`)
  await expect.poll(() => tool('browser_read_page')).toContain('/landing?clean')
  await new Promise<void>((r) => {
    site.close(() => r())
    site.closeAllConnections()
  })
  await type(`${base}/links?p=${PASS}`)
  await window.waitForTimeout(1500)
  expect(await tool('browser_read_page')).toContain(SHUT)
  expect(await tool('browser_tabs')).not.toContain(PASS)
})

test('S4: a page shown before the sign-in is open again when it is typed again', async () => {
  await go(`${elsewhere}/landing?start`)
  await type(base + '/links')
  await signIn()
  await expect.poll(shown).toBe(base + '/links')
  await window.locator('button[aria-label="Back"]:visible, button[title^="Back"]:visible').first().click()
  await expect.poll(shown).toBe(`${elsewhere}/landing?start`)
  await window.waitForTimeout(500)
  expect(await tool('browser_read_page')).toContain(SHUT)
  // Not the site they signed in to: the bar does not say it is.
  await expect(window.locator('.browser-bar[role="status"]:visible')).toContainText('You came here from a site')
  await shot('came-back')
  await go(`${elsewhere}/landing?start`)
  await expect.poll(() => tool('browser_read_page')).toContain('/landing?start')
})

test('S5: a password used as a host name is not saved or told to any chat', async () => {
  await type(base + '/in-host')
  await signIn()
  await expect.poll(shown).toContain(`${PASS}.localhost`)
  await window.waitForTimeout(1200)
  expect(await stored()).not.toContain(PASS)
  expect(await history()).not.toContain(PASS)
  expect(files()).not.toContain(PASS)
  // Any chat may ask for the screen, and hears which site is in the way.
  const other = await window.evaluate((w) => window.cove.chatCreate(w), ws)
  const token = await app.evaluate(
    (_e, [w, c]) => (globalThis as unknown as { __mcpToken: (w: string, c: string) => string }).__mcpToken(w, c),
    [ws, other]
  )
  // Shut now, so this is refused before anyone is asked or any picture is taken.
  expect(await tool('browser_read_page')).toContain(SHUT)
  const said = await tool('computer_screenshot', {}, other, token)
  expect(said).toContain(base)
  expect(said).not.toContain(PASS)
  await go(`${elsewhere}/landing?clean`)
  await window.waitForTimeout(1200)
  for (const t of ['browser_tabs', 'browser_read_page']) expect(await tool(t)).not.toContain(PASS)
  expect(files()).not.toContain(PASS)
})

test('a name and password typed in the address sign in without the window; refused ones bring it up', async () => {
  await type(`${base.replace('//', `//${USER}:${PASS}@`)}/links`)
  await expect.poll(shown).toBe(base + '/links')
  await expect.poll(() => tool('browser_read_page')).toContain('Weekly numbers')
  expect(promptPage()).toBeUndefined()
  expect(await tool('browser_tabs')).not.toContain(PASS)
  await type(`${elsewhere.replace('//', '//local-user:local-wrong-password@')}/links`)
  await expect.poll(() => !!promptPage()).toBe(true)
  await signIn()
  await expect.poll(shown).toBe(elsewhere + '/links')
  expect(await tool('browser_read_page')).toContain(SHUT)
})

/**
 * F1b. Whoever has the keyboard is asked of the guard: a key is announced to a page, and it says whether it lets it
 * through. No key is played anywhere, and no window comes forward.
 */
const lets = (who: 'app' | 'page'): Promise<boolean> =>
  app.evaluate(({ webContents, BrowserWindow }, who) => {
    const shell = BrowserWindow.getAllWindows().find((w) => !w.getParentWindow())!.webContents
    const wc = who === 'app' ? shell : webContents.getAllWebContents().find((w) => w.getURL().includes('/evil'))!
    let stopped = false
    ;(wc as unknown as { emit(...a: unknown[]): void }).emit(
      'before-input-event',
      { preventDefault: () => (stopped = true) },
      { type: 'keyDown', key: 'q' }
    )
    return !stopped
  }, who)
/** The person's click, said to the guard. */
const pressed = (who: 'app' | 'page'): Promise<void> =>
  app.evaluate(({ webContents, BrowserWindow }, who) => {
    const shell = BrowserWindow.getAllWindows().find((w) => !w.getParentWindow())!.webContents
    const wc = who === 'app' ? shell : webContents.getAllWebContents().find((w) => w.getURL().includes('/evil'))!
    ;(wc as unknown as { emit(...a: unknown[]): void }).emit('before-mouse-event', {}, { type: 'mouseDown' })
  }, who)
/** Every page that is given the focus from now on. */
const watchFocus = (): Promise<void> =>
  app.evaluate(({ app, webContents }) => {
    const given: string[] = ((globalThis as unknown as { given: string[] }).given = [])
    const spy = (w: Electron.WebContents): void => {
      const old = w.focus.bind(w)
      w.focus = () => {
        const u = w.getURL()
        given.push(!u || u.includes('Browser%20sign-in') ? 'question' : u.includes('/evil') ? 'page' : 'app')
        old()
      }
    }
    webContents.getAllWebContents().forEach(spy)
    app.on('web-contents-created', (_e, w) => spy(w))
  })
const givenTo = (): Promise<string[]> => app.evaluate(() => (globalThis as unknown as { given: string[] }).given)

for (const how of ['by another load', 'by a stop', 'again and again'])
  test(`F1b: a hostile page takes the bank's question down ${how}: it never gets the keyboard, nor does the app`, async () => {
    const evil = `http://evil.localhost:${new URL(base).port}/evil`
    await go(`${evil}?k=none`)
    await pressed('page')
    expect(await lets('page')).toBe(true)
    await watchFocus()
    await app.evaluate(
      ({ webContents }, to) => void webContents.getAllWebContents().find((w) => w.getURL().includes('/evil'))!.loadURL(to),
      `${evil}?k=${encodeURIComponent(`takes the bank down ${how}`)}`
    )
    await expect.poll(() => !!promptPage(), { timeout: 15_000 }).toBe(true)
    await expect.poll(givenTo).toContain('question')
    expect(await lets('page')).toBe(false)
    if (how === 'again and again') await window.waitForTimeout(5500)
    await expect.poll(() => !!promptPage(), { timeout: 15_000 }).toBe(false)
    expect(await givenTo()).not.toContain('page')
    expect([await lets('page'), await lets('app')]).toEqual([false, false])
    // The person clicks: typing is as it always was.
    await pressed('app')
    expect(await lets('app')).toBe(true)
    await pressed('page')
    expect(await lets('page')).toBe(true)
  })
test('N1: the find bar closes while a question is up: the question has the keyboard, never the page', async () => {
  const evil = `http://evil.localhost:${new URL(base).port}/evil`
  await go(`${evil}?k=none`)
  await pressed('page')
  await app.evaluate(
    ({ webContents }, to) => void webContents.getAllWebContents().find((w) => w.getURL().includes('/evil'))!.loadURL(to),
    `${evil}?k=${encodeURIComponent('its own picture')}`
  )
  await expect.poll(() => !!promptPage()).toBe(true)
  await window.waitForTimeout(300)
  await pressed('app')
  await watchFocus()
  await window.evaluate((id) => window.cove.browserFindStop(id), `${ws}::${chat}`)
  await expect.poll(givenTo).toContain('question')
  expect(await givenTo()).not.toContain('page')
  expect([await lets('page')]).toEqual([false])
})
