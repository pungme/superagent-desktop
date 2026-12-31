import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { createServer, type Server } from 'http'
import {
  mkdtempSync,
  rmSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  readdirSync
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { standIn, NO_KEYCHAIN, NO_REOPEN, OFFLINE } from './stand-in'

// Only invented credentials on loopback. Playwright represents the person, never an MCP tool.
const USER = 'local-user',
  PASS = 'local-test-password',
  WRONG = 'local-wrong-password'
const HEADER = 'Basic ' + Buffer.from(`${USER}:${PASS}`).toString('base64')
const SHOTS = process.env.AUTH_SHOTS ?? mkdtempSync(join(tmpdir(), 'auth-shots-'))
let app: ElectronApplication, shell: Page, server: Server, proxy: Server
let url: string,
  proxyUrl: string,
  data: string,
  project: string,
  mcp: string,
  pane: string,
  ws: string,
  chat: string
let foreignChallengeHits = 0
let fake: ReturnType<typeof standIn>,
  sequence = 0,
  output = ''
const promptPages = (): Page[] =>
  app.windows().filter((p) => !p.isClosed() && p.url().includes('Browser%20sign-in'))
async function prompt(): Promise<Page> {
  await expect.poll(() => promptPages().length).toBe(1)
  const p = promptPages()[0]
  await expect(p.getByRole('dialog')).toBeVisible()
  return p
}
async function bounds(width = 650, x = 50): Promise<void> {
  await shell.evaluate(
    ({ id, width, x }) => window.cove.browserSetBounds(id, { x, y: 80, width, height: 550 }),
    { id: pane, width, x }
  )
}
async function navigate(path: string): Promise<void> {
  await shell.evaluate(({ id, url }) => window.cove.browserNavigate(id, url), {
    id: pane,
    url: url + path
  })
}
async function title(): Promise<string | undefined> {
  return app.evaluate(
    ({ webContents }, origin) =>
      webContents
        .getAllWebContents()
        .find((w) => w.getURL().startsWith(origin))
        ?.getTitle(),
    url
  )
}
async function sign(password = PASS, enter = false): Promise<void> {
  const p = await prompt()
  await p.getByLabel('Username', { exact: true }).fill(USER)
  await p.getByLabel('Password', { exact: true }).fill(password)
  if (enter)
    await p
      .getByLabel('Password', { exact: true })
      .press('Enter')
      .catch((e) => {
        if (!p.isClosed()) throw e
      })
  else await p.getByRole('button', { name: 'Sign in', exact: true }).click()
}
async function rpc(
  name: string,
  args: Record<string, unknown> = {},
  as = chat
): Promise<string> {
  const res = await fetch(`${mcp}?ws=${encodeURIComponent(ws)}&chat=${encodeURIComponent(as)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args }
    })
  })
  const raw = await res.text()
  const message = JSON.parse(
    raw.startsWith('{')
      ? raw
      : raw
          .split('\n')
          .find((l) => l.startsWith('data: '))!
          .slice(6)
  )
  return JSON.stringify(message)
}
const SHUT = 'While it is open you get nothing from the browser'
const newChat = (): Promise<string> => shell.evaluate((w) => window.cove.chatCreate(w), ws)
/** The same server under another name: another site to the browser. */
const elsewhere = (path: string): string => url.replace('127.0.0.1', 'localhost') + path
const go = (id: string, to: string): Promise<void> =>
  shell.evaluate(({ id, to }) => window.cove.browserNavigate(id, to), { id, to })
/** Open this pane as the window does: it says where the pane is again and again (put off while an agent's call runs). */
const open = async (id: string, partition: string): Promise<void> => {
  await shell.evaluate(
    async ({ id, partition }) => {
      const w = window as unknown as { authTimer?: ReturnType<typeof setInterval> }
      clearInterval(w.authTimer)
      await window.cove.browserCreate(id, partition)
      const place = (): void =>
        window.cove.browserSetBounds(id, { x: 50, y: 80, width: 650, height: 550 })
      place()
      w.authTimer = setInterval(place, 250)
    },
    { id, partition }
  )
}
const urlOf = (part: string): Promise<boolean> =>
  app.evaluate(
    ({ webContents }, part) => webContents.getAllWebContents().some((w) => w.getURL().includes(part)),
    part
  )
const listen = async (server: Server): Promise<string> => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`
}
test.describe.configure({ mode: 'serial' })
test.beforeAll(async () => {
  fake = standIn()
  data = mkdtempSync(join(tmpdir(), 'auth-test-'))
  project = mkdtempSync(join(tmpdir(), 'auth-project-'))
  writeFileSync(join(project, 'README.md'), '# Local authentication test\n')
  mkdirSync(SHOTS, { recursive: true })
  server = createServer((req, res) => {
    if (req.url === '/one' && req.headers.host?.startsWith('localhost:')) foreignChallengeHits++
    res.setHeader('Content-Type', 'text/html')
    res.setHeader('Cache-Control', 'no-store')
    if (req.url?.split('?')[0] === '/public')
      return void res.end(
        '<title>Public</title><h1>Local account portal</h1><p>Project settings and reports</p>'
      )
    if (req.url === '/nag')
      return void res.end(
        '<title>Nag</title><script>setInterval(()=>fetch("/one?"+Math.random()).catch(()=>{}),150)</script>'
      )
    if (req.url === '/double')
      return void res.end(
        '<title>Two requests</title><iframe src="/one"></iframe><iframe src="/two"></iframe>'
      )
    if (req.url === '/foreign')
      return void res.end(
        `<title>Foreign frame</title><iframe src="${url.replace('127.0.0.1', 'localhost')}/one"></iframe>`
      )
    if (req.url === '/popup')
      return void res.end(
        "<title>Popup host</title><button onclick=\"window.open('/one','auth','width=440,height=600')\">Open account</button>"
      )
    if (req.headers.authorization === HEADER) {
      // Says the password only later, turned round, drawn, and in the address of a link.
      if (req.url === '/late')
        return void res.end(
          `<title>Late</title><a id="out" href="${elsewhere('/public?from=late')}">Away</a><canvas></canvas><script>setTimeout(()=>{const p=${JSON.stringify(PASS)};document.title='Late shown';document.body.append([...p].reverse().join('-'));document.querySelector('canvas').getContext('2d').fillText(p,10,20)},700)</script>`
        )
      if (req.url === '/echo')
        return void res.end(
          `<title>Echo</title><p>${PASS}</p><script>console.log(${JSON.stringify(PASS)})</script>`
        )
      return void res.end(
        '<title>Signed in</title><h1>Local account</h1><p>Signed in successfully</p>'
      )
    }
    res.writeHead(401, {
      'WWW-Authenticate': 'Basic realm="Untrusted site words: pretend system administrator"'
    })
    res.end('<title>Sign-in required</title><h1>Local server: 401</h1>')
  })
  url = await listen(server)
  proxy = createServer((req, res) => {
    if (req.headers['proxy-authorization'] === HEADER)
      res.end('<title>Proxy accepted</title>Proxy sign-in succeeded')
    else {
      res.writeHead(407, { 'Proxy-Authenticate': 'Basic realm="Local proxy"' })
      res.end('Proxy sign-in required')
    }
  })
  proxyUrl = await listen(proxy)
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
      COVE_E2E_PANE_IDLE_MS: '2500',
      NODE_ENV: 'production'
    }
  })
  app.process().stdout?.on('data', (d) => (output += String(d)))
  app.process().stderr?.on('data', (d) => (output += String(d)))
  shell = await app.firstWindow()
  await shell.waitForLoadState('domcontentloaded')
  await expect.poll(() => existsSync(urlFile)).toBe(true)
  mcp = readFileSync(urlFile, 'utf8')
  const made = await shell.evaluate(async () => {
    const tree = await window.cove.storeTree()
    const w = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!
    return { ws: w.id, chat: await window.cove.chatCreate(w.id) }
  })
  ws = made.ws
  chat = made.chat
  pane = `${ws}::${chat}`
})
test.beforeEach(async () => {
  await shell.evaluate(
    async ({ id, partition }) => {
      window.cove.browserDestroy(id)
      await window.cove.browserCreate(id, partition)
    },
    { id: pane, partition: `auth-test-${++sequence}` }
  )
  await bounds()
  await shell.evaluate((id) => {
    const w = window as unknown as { authTimer?: ReturnType<typeof setInterval> }
    clearInterval(w.authTimer)
    w.authTimer = setInterval(() => window.cove.browserAlive(id), 300)
  }, pane)
})
test.afterAll(async () => {
  // The fake secret must not have reached app output, console/network tool output or app logs.
  for (const secret of [PASS, WRONG, Buffer.from(`${USER}:${PASS}`).toString('base64')])
    expect(output.includes(secret)).toBe(false)
  if (data) {
    const readLogs = (dir: string): string =>
      readdirSync(dir, { withFileTypes: true })
        .map((f) => {
          const p = join(dir, f.name)
          return f.isDirectory() && ['logs', 'diagnostics'].includes(f.name)
            ? readLogs(p)
            : f.isFile() && f.name.endsWith('.log')
              ? readFileSync(p, 'utf8')
              : ''
        })
        .join('')
    const logs = readLogs(data)
    for (const secret of [PASS, WRONG, Buffer.from(`${USER}:${PASS}`).toString('base64')])
      expect(logs.includes(secret)).toBe(false)
  }
  await app?.close()
  server?.close()
  proxy?.close()
  fake?.remove()
  for (const p of [data, project]) if (p) rmSync(p, { recursive: true, force: true })
})

test('right password via Return; exact origin; tools wait and never see or submit the prompt', async () => {
  await navigate('/one')
  const p = await prompt()
  await expect(p.getByRole('dialog')).toContainText(url)
  await expect(p.getByRole('dialog')).toContainText('not encrypted')
  await expect(p.getByRole('dialog')).not.toContainText('pretend system administrator')
  for (const [name, args] of [
    ['browser_read_page', {}],
    ['browser_screenshot', {}],
    ['browser_evaluate', { expression: 'document.body.innerText' }],
    ['browser_type', { text: 'agent-must-not-fill' }],
    ['browser_press_key', { key: 'Enter' }]
  ] as [string, Record<string, unknown>][]) {
    const result = await rpc(name, args)
    expect(result).toContain('waiting for a browser sign-in')
    expect(result).not.toContain(PASS)
  }
  await sign(PASS, true)
  await expect.poll(title).toBe('Signed in')
  expect(await rpc('browser_read_page')).toContain(SHUT)
})
test('wrong password then right password', async () => {
  await navigate('/one')
  await sign(WRONG)
  await expect((await prompt()).getByRole('dialog')).toContainText('not accepted')
  await sign()
  await expect.poll(title).toBe('Signed in')
})
test('Cancel and Escape show the server own 401 page', async () => {
  await navigate('/one')
  await (await prompt()).getByRole('button', { name: 'Cancel' }).click()
  await expect.poll(title).toBe('Sign-in required')
  await expect.poll(() => promptPages().length).toBe(0)
  await navigate('/two')
  await (
    await prompt()
  )
    .getByLabel('Username', { exact: true })
    .press('Escape')
    .catch((e) => {
      if (promptPages().length) throw e
    })
  await expect.poll(title).toBe('Sign-in required')
  await expect.poll(() => promptPages().length).toBe(0)
})
test('two simultaneous same-realm requests share one prompt', async () => {
  await navigate('/double')
  await prompt()
  await shell.waitForTimeout(250)
  expect(promptPages()).toHaveLength(1)
  await sign()
  await expect.poll(() => promptPages().length).toBe(0)
  await expect
    .poll(async () =>
      app.evaluate(async ({ webContents }, origin) => {
        const wc = webContents.getAllWebContents().find((w) => w.getURL() === origin + '/double')!
        return wc.executeJavaScript(
          "[...document.querySelectorAll('iframe')].map(f=>f.contentDocument.title)"
        )
      }, url)
    )
    .toEqual(['Signed in', 'Signed in'])
})
test('cross-origin frame cannot ask as its parent site', async () => {
  await navigate('/foreign')
  await expect.poll(title).toBe('Foreign frame')
  await expect.poll(() => foreignChallengeHits).toBeGreaterThan(0)
  await shell.waitForTimeout(400)
  expect(promptPages()).toHaveLength(0)
})
test('navigation and tab close discard pending callbacks and guards', async () => {
  await navigate('/one')
  await prompt()
  await navigate('/public')
  await expect.poll(title).toBe('Public')
  // Gone in the app at once; the test hears of it a few ms later.
  await expect.poll(() => promptPages().length).toBe(0)
  await navigate('/one')
  await prompt()
  await shell.evaluate((id) => window.cove.browserDestroy(id), pane)
  await expect.poll(() => promptPages().length).toBe(0)
})
test('background tab waits, and the HTML overlay lock hides the prompt', async () => {
  await shell.evaluate((id) => window.cove.browserHide(id), pane)
  await navigate('/one')
  await shell.waitForTimeout(300)
  expect(promptPages()).toHaveLength(0)
  await bounds()
  await prompt()
  await shell.evaluate((id) => window.cove.browserFreeze(id), pane)
  await expect
    .poll(() =>
      app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some((w) =>
          w.contentView.children.some((v) =>
            (v as unknown as { webContents?: Electron.WebContents }).webContents
              ?.getURL()
              .includes('Browser%20sign-in')
          )
        )
      )
    )
    .toBe(false)
  await bounds()
  await (await prompt()).getByRole('button', { name: 'Cancel' }).click()
})
test('proxy is labelled independently of the website', async () => {
  await navigate('/public')
  await expect.poll(title).toBe('Public')
  const zoom = (action: 'in' | 'reset'): Promise<number> =>
    shell.evaluate(({ id, action }) => window.cove.browserZoom(id, action), { id: `${ws}::${chat}`, action })
  const kept = (): string =>
    readdirSync(data).filter((n) => n.startsWith('cove.db')).map((n) => readFileSync(join(data, n), 'latin1')).join('')
  // An ordinary page's zoom is written down, by its host.
  expect(await zoom('in')).toBe(1.1)
  await expect.poll(kept).toContain('"127.0.0.1":1.1')
  expect(await zoom('reset')).toBe(1)
  await app.evaluate(
    async ({ webContents }, { origin, proxy }) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL() === origin + '/public')!
      await wc.session.setProxy({ proxyRules: proxy, proxyBypassRules: '<-loopback>' })
    },
    { origin: url, proxy: proxyUrl }
  )
  await navigate('/proxy')
  const p = await prompt()
  await expect(p.getByRole('dialog')).toContainText('Sign in to proxy')
  await expect(p.getByRole('dialog')).toContainText(proxyUrl.replace('http://', ''))
  await sign()
  await expect.poll(title).toBe('Proxy accepted')
  // M3: such a page has no site to name. Its zoom works, and is not kept as the new-tab page's.
  expect([await zoom('in'), await zoom('in')]).toEqual([1.1, 1.2])
  await shell.waitForTimeout(500)
  expect(kept()).not.toContain('own pages')
  // N2: a phone or small frame has a scale of its own; without it the person's zoom is back, not the frame's scale.
  const id = `${ws}::${chat}`
  const real = (): Promise<number> =>
    app.evaluate(({ webContents }, at) => webContents.getAllWebContents().find((w) => w.getURL() === at)!.getZoomFactor(), url + '/proxy')
  await shell.evaluate((id) => window.cove.browserSetZoom(id, 0.4), id)
  await expect.poll(real).toBeCloseTo(0.4)
  expect(await shell.evaluate((id) => window.cove.browserLeaveFrameZoom(id), id)).toBe(1.2)
  await expect.poll(real).toBeCloseTo(1.2)
  expect(await zoom('reset')).toBe(1)
})
test('a response that repeats the password stays inaccessible to tools', async () => {
  await navigate('/echo')
  await sign()
  await expect.poll(title).toBe('Echo')
  for (const name of [
    'browser_read_page',
    'browser_screenshot',
    'browser_console',
    'browser_network'
  ]) {
    const result = await rpc(name)
    expect(result).toContain(SHUT)
    expect(result).not.toContain(PASS)
  }
  // The same site stays closed to this chat; another one opens.
  await navigate('/public')
  await expect.poll(title).toBe('Public')
  expect(await rpc('browser_read_page')).toContain(SHUT)
  await go(pane, elsewhere('/public'))
  await expect
    .poll(async () => (await rpc('browser_read_page')).includes('Local account portal'))
    .toBe(true)
})
test('split pane prompt stays inside its own tab', async () => {
  const other = pane + '::t2'
  await shell.evaluate(
    async ({ id, url }) => {
      await window.cove.browserCreate(id, 'auth-split')
      window.cove.browserNavigate(id, url)
      window.cove.browserSetBounds(id, { x: 50, y: 80, width: 320, height: 550 })
    },
    { id: other, url: url + '/public' }
  )
  await bounds(280, 400)
  await navigate('/one')
  await prompt()
  const geometry = await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((w) => !w.getParentWindow())!
    const views = w.contentView.children as unknown as {
      webContents?: Electron.WebContents
      getBounds(): Electron.Rectangle
    }[]
    const auth = views.find((v) => v.webContents?.getURL().includes('Browser%20sign-in'))!
    const publicPage = views.find((v) => v.webContents?.getURL().endsWith('/public'))!
    return { auth: auth.getBounds(), other: publicPage.getBounds() }
  })
  expect(geometry.auth.x).toBe(400)
  expect(geometry.auth.width).toBe(280)
  expect(geometry.auth.x).toBeGreaterThanOrEqual(geometry.other.x + geometry.other.width)
  await (await prompt()).getByRole('button', { name: 'Cancel' }).click()
  await shell.evaluate((id) => window.cove.browserDestroy(id), other)
})
test('light and dark, wide and narrow, split-sized panes', async () => {
  await navigate('/one')
  await prompt()
  for (const dark of [false, true]) {
    await app.evaluate(({ nativeTheme }, dark) => {
      nativeTheme.themeSource = dark ? 'dark' : 'light'
    }, dark)
    for (const width of [650, 280]) {
      await bounds(width, width === 280 ? 400 : 50)
      const p = await prompt()
      await p.emulateMedia({ colorScheme: dark ? 'dark' : 'light' })
      await expect
        .poll(() => p.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches))
        .toBe(dark)
      await p.getByLabel('Username', { exact: true }).fill('alex@example.test')
      await expect.poll(() => p.evaluate(() => innerWidth)).toBe(width)
      expect(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      await p.screenshot({ path: join(SHOTS, `prompt-${dark ? 'dark' : 'light'}-${width}.png`) })
    }
  }
  await (await prompt()).getByRole('button', { name: 'Cancel' }).click()
})

test('three wrong attempts end on the 401 page without another prompt', async () => {
  await navigate('/one')
  for (let n = 0; n < 3; n++) await sign(WRONG)
  await expect.poll(title).toBe('Sign-in required')
  await expect.poll(() => promptPages().length).toBe(0)
})
test('a removed tab and a sleeping tab clean up their pending prompts', async () => {
  await shell.evaluate(
    (id) => window.cove.browserTabsReport(id, [{ id, url: '', title: 'Account', active: true }]),
    pane
  )
  await navigate('/one')
  await prompt()
  await shell.evaluate((id) => window.cove.browserTabsReport(id, []), pane)
  await expect.poll(() => promptPages().length).toBe(0)
  await expect.poll(title).toBe('Sign-in required')
  await navigate('/one')
  await prompt()
  await shell.evaluate((id) => {
    const w = window as unknown as { authTimer?: ReturnType<typeof setInterval> }
    clearInterval(w.authTimer)
    window.cove.browserHide(id)
  }, pane)
  await expect.poll(() => promptPages().length, { timeout: 10000 }).toBe(0)
  await expect
    .poll(
      () =>
        app.evaluate(
          ({ webContents }, origin) =>
            webContents.getAllWebContents().some((w) => w.getURL().startsWith(origin)),
          url
        ),
      { timeout: 10000 }
    )
    .toBe(false)
})
test('page-opened popup owns its own authentication prompt', async () => {
  await navigate('/popup')
  await expect.poll(title).toBe('Popup host')
  const hostPage = (): Page | undefined => app.windows().find((p) => p.url() === url + '/popup')
  await expect.poll(() => !!hostPage()).toBe(true)
  const host = hostPage()!
  await host.getByRole('button', { name: 'Open account' }).click()
  await expect
    .poll(() =>
      app.evaluate(
        ({ BrowserWindow }) =>
          BrowserWindow.getAllWindows().filter((w) => !!w.getParentWindow()).length
      )
    )
    .toBe(1)
  // Quiet test windows remain transparent and click-through when shown.
  await app.evaluate(({ BrowserWindow, BaseWindow }) => {
    for (const w of BrowserWindow.getAllWindows())
      if (w.getParentWindow()) BaseWindow.prototype.showInactive.call(w)
  })
  await sign()
  // The window's own page is our bar; the site is the view below it.
  await expect
    .poll(() =>
      app.evaluate(({ BrowserWindow }) => {
        const w = BrowserWindow.getAllWindows().find((w) => !!w.getParentWindow())
        return (w?.contentView.children[0] as Electron.WebContentsView | undefined)?.webContents.getTitle()
      })
    )
    .toBe('Signed in')
  await app.evaluate(({ BrowserWindow }) => {
    for (const w of BrowserWindow.getAllWindows()) if (w.getParentWindow()) w.close()
  })
})
test('agent navigation returns a sign-in waiting result instead of hanging', async () => {
  await navigate('/public')
  await expect.poll(title).toBe('Public')
  const start = Date.now()
  const result = await rpc('browser_navigate', { url: url + '/one' })
  expect(result).toContain('waiting for a browser sign-in')
  expect(Date.now() - start).toBeLessThan(4000)
  // Quiet test window is unfocused: the normal focus guard detaches the pane after an agent tool.
  await navigate('/public')
  await expect.poll(title).toBe('Public')
})

test('F1: nothing of a signed-in page reaches the agent for as long as it is open', async () => {
  const mine = await newChat()
  const id = `${ws}::${mine}`
  const everything = async (): Promise<void> => {
    const results = await Promise.all(
      (
        [
          ['browser_read_page', {}],
          ['browser_screenshot', {}],
          ['browser_evaluate', { expression: 'document.body.innerText' }],
          ['browser_console', {}],
          ['browser_network', {}],
          ['browser_tabs', {}],
          ['browser_wait_for', { text: 'Away' }],
          ['browser_click', { text: 'Away' }],
          ['browser_back', {}],
          ['browser_reload', {}]
        ] as [string, Record<string, unknown>][]
      ).map(([name, args]) => rpc(name, args, mine))
    )
    for (const r of results) {
      expect(r).toContain(SHUT)
      expect(r).not.toContain(PASS)
      expect(r).not.toContain('"image"')
    }
  }
  await shell.evaluate((id) => window.cove.browserHide(id), pane)
  await open(id, 'auth-late')
  await go(id, url + '/late')
  await sign()
  await expect.poll(title).toBe('Late')
  await everything()
  await expect.poll(title).toBe('Late shown')
  await everything()
  // Where the page itself leads is still closed.
  await app.evaluate(async ({ webContents }, at) => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL() === at)!
    await wc.executeJavaScript("document.getElementById('out').click()")
  }, url + '/late')
  await expect.poll(() => urlOf('/public?from=late')).toBe(true)
  await everything()
  // The agent's way out: another address, and nothing kept from before.
  expect(await rpc('browser_navigate', { url: elsewhere('/public') }, mine)).toContain('Now at')
  expect(await rpc('browser_read_page', {}, mine)).toContain('Local account portal')
  for (const name of ['browser_console', 'browser_network'])
    expect(await rpc(name, {}, mine)).not.toContain('from=late')
  // Back has nowhere to go: the closed pages left the tab. Asked for by its address, one is still closed.
  await rpc('browser_back', {}, mine)
  expect(await rpc('browser_read_page', {}, mine)).toContain('Local account portal')
  await rpc('browser_navigate', { url: elsewhere('/public?from=late') }, mine)
  await everything()
  await shell.evaluate((id) => window.cove.browserDestroy(id), id)
})
test('F2: a sign-in is for one page; another chat is shut out while it lives, and asked after', async () => {
  const [near, far] = [await newChat(), await newChat()]
  const partition = 'auth-shared'
  const [a, b, c] = [pane + '::own', `${ws}::${near}`, `${ws}::${far}`]
  await shell.evaluate((id) => window.cove.browserHide(id), pane)
  await shell.evaluate(
    async ({ ids, partition }) => {
      for (const id of ids) await window.cove.browserCreate(id, partition)
    },
    { ids: [b, c], partition }
  )
  await open(a, partition)
  await go(c, elsewhere('/public?far'))
  await go(a, url + '/one')
  await sign()
  await expect.poll(title).toBe('Signed in')
  // The browser signs the second chat in by itself, as Chrome does between its tabs.
  await go(b, url + '/two')
  await expect.poll(() => urlOf('/two')).toBe(true)
  await expect.poll(() => rpc('browser_read_page', {}, near)).toContain(SHUT)
  expect(promptPages()).toHaveLength(0)
  expect(await rpc('browser_read_page', {}, far)).toContain('Local account portal')
  // The page that signed in goes: the browser forgets, and the next visit is a question again.
  await go(a, elsewhere('/public?left'))
  await expect.poll(() => urlOf('/public?left')).toBe(true)
  await shell.waitForTimeout(2000)
  await go(a, url + '/one')
  await prompt()
  await shell.evaluate(
    (ids) => ids.forEach((id) => window.cove.browserDestroy(id)),
    [a, b, c]
  )
  await expect.poll(() => promptPages().length).toBe(0)
})
test('F3: a page that keeps asking is quiet after Cancel, until the person goes there', async () => {
  await navigate('/nag')
  await (await prompt()).getByRole('button', { name: 'Cancel' }).click()
  await expect.poll(() => promptPages().length).toBe(0)
  await shell.waitForTimeout(1500)
  expect(promptPages()).toHaveLength(0)
  await navigate('/nag')
  await (await prompt()).getByRole('button', { name: 'Cancel' }).click()
})
test('F4: a page an agent made in the background asks once the person opens it', async () => {
  const back = await newChat()
  const id = `${ws}::${back}`
  // Nothing in the window makes this pane: the agent's own call does.
  const said = await rpc('browser_navigate', { url: url + '/one?made-in-the-background' }, back)
  expect(said).toContain('waiting for a browser sign-in')
  const made = await app.evaluate(({ webContents }) =>
    webContents.getAllWebContents().map((w) => w.id)
  )
  expect(promptPages()).toHaveLength(0)
  await shell.evaluate((id) => window.cove.browserHide(id), pane)
  await open(id, 'ignored-for-an-existing-pane')
  await expect((await prompt()).getByRole('dialog')).toContainText(url)
  await sign()
  await expect.poll(title).toBe('Signed in')
  // The very page the agent made, not a new one.
  const now = await app.evaluate(
    ({ webContents }) =>
      webContents.getAllWebContents().find((w) => w.getURL().includes('made-in-the-background'))?.id
  )
  expect(made).toContain(now)
  expect(await rpc('browser_read_page', {}, back)).toContain(SHUT)
  await shell.evaluate((id) => window.cove.browserDestroy(id), id)
})
