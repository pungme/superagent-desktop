import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test'
import { execFileSync } from 'child_process'
import { join } from 'path'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { createServer, Server } from 'http'
import type { AddressInfo } from 'net'

/**
 * What a browser does that ours did not (docs/agent-notes/browser-like-a-browser.md): a site asks before it
 * uses something of the person's, links open tabs, find in page, downloads without a save window, the page
 * menu, a video in full screen. And for each new power: a page or an agent cannot use it by itself.
 *
 * Local pages only. BARS_SHOTS=<dir> keeps pictures, light and dark (the page is a native view, so a picture
 * is the window and its page stacked by scripts/_compose-layers.py).
 */
const SHOTS = process.env.BARS_SHOTS
const AGENT_MS = 700
let app: ElectronApplication
let window: Page
let dataDir: string
let projectDir: string
let site: Server
let other: Server
let base = ''
let otherBase = ''
let mcpUrl = ''
let wsId = ''
let chatId = ''

const home = (): string => `<!doctype html><meta charset="utf-8"><title>Garden shop</title>
<body style="margin:0;font:16px/1.6 -apple-system,sans-serif;color:#223">
<style>a,button{position:absolute;left:20px;width:220px;height:30px}</style>
<a id="blank" style="top:20px" href="/two" target="_blank">Watering guide</a>
<a id="plain" style="top:60px" href="/three">Opening hours</a>
<a id="file" style="top:100px" href="/order.pdf" download>Order form (PDF)</a>
<a id="tool" style="top:140px" href="/setup.command" download>Set-up tool</a>
<a id="blankfile" style="top:180px" href="/list.zip" target="_blank">Plant list</a>
<button id="full" style="top:220px" onclick="document.documentElement.requestFullscreen()">Full screen</button>
<p style="position:absolute;top:260px;left:20px;width:520px">Tomatoes like sun. Water tomatoes in the morning. Pick tomatoes when they are red.</p>
<iframe src="${otherBase}/frame" style="position:absolute;top:360px;left:20px;width:200px;height:40px"></iframe>`

const listen = async (h: Parameters<typeof createServer>[1]): Promise<[Server, string]> => {
  const s = createServer(h as never)
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()))
  return [s, String((s.address() as AddressInfo).port)]
}

async function tool(name: string, args: object = {}, chat = chatId): Promise<string> {
  const r = await fetch(`${mcpUrl}?ws=${encodeURIComponent(wsId)}&chat=${encodeURIComponent(chat)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
  })
  return r.text()
}

test.describe.configure({ timeout: 25_000 })

test.beforeAll(async () => {
  let port = ''
  ;[other, port] = await listen((_q, r) => {
    r.writeHead(200, { 'content-type': 'text/html' })
    r.end('<!doctype html><title>frame</title>a frame')
  })
  otherBase = `http://localhost:${port}`
  ;[site, port] = await listen((q, r) => {
    const file = { '/order.pdf': 40_000, '/setup.command': 900, '/list.zip': 2_000_000 }[q.url ?? '']
    if (file) {
      r.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-length': file,
        'content-disposition': 'attachment'
      })
      return r.end(Buffer.alloc(file, 1))
    }
    r.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'basket=3; Path=/' })
    r.end(q.url === '/' ? home() : `<!doctype html><title>Page ${q.url}</title><h1>Page ${q.url}</h1>`)
  })
  base = `http://127.0.0.1:${port}`
  dataDir = mkdtempSync(join(tmpdir(), 'cove-parity-data-'))
  projectDir = mkdtempSync(join(tmpdir(), 'cove-parity-proj-'))
  writeFileSync(join(projectDir, 'README.md'), '# e2e\n')
  const urlFile = join(dataDir, 'mcp-url.txt')
  app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', join(process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out'), 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: dataDir,
      COVE_E2E_PROJECT: projectDir,
      COVE_E2E_MCP_URL_FILE: urlFile,
      COVE_E2E_AGENT_MS: String(AGENT_MS),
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
  // Menus and Finder are the Mac's own: keep what they were given, show nothing.
  await app.evaluate(({ Menu, shell }) => {
    const g = globalThis as unknown as { __menu: unknown[]; __shown: string[] }
    g.__menu = []
    g.__shown = []
    const build = Menu.buildFromTemplate.bind(Menu)
    Menu.buildFromTemplate = (t) => {
      const m = build(t)
      m.popup = () => void (g.__menu = m.items)
      return m
    }
    shell.showItemInFolder = (p) => void g.__shown.push(p)
    shell.openPath = async (p) => (g.__shown.push('open ' + p), '')
  })
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]
    w.setContentSize(1500, 900)
    // In front, as far as the app knows: in a window left behind, pages are taken out (focus guard).
    w.isFocused = () => true
  })
  window.setDefaultTimeout(8000)
  await window.click('.sidebar-item:has-text("e2e-project")')
  await window.click('.toolbar-btn[data-tab="browser"]:visible', { timeout: 10_000 })
  await go('/')
})

test.afterEach(async ({}, info) => {
  if (info.status === info.expectedStatus) return
  await window.screenshot({ path: info.outputPath('window.png') }).catch(() => {})
  const views = await app
    .evaluate(({ BrowserWindow }) =>
      (BrowserWindow.getAllWindows()[0].contentView.children as Electron.WebContentsView[]).map((v) => [
        v.webContents?.getURL().slice(0, 80), v.getVisible(), v.getBounds().x
      ])
    )
    .catch(() => 'gone')
  console.log('VIEWS', JSON.stringify(views))
  console.log(readFileSync(join(dataDir, 'pane-debug.log'), 'utf8').split('\n').slice(-25).join('\n'))
})

test.afterAll(async () => {
  await app?.close()
  site?.close()
  other?.close()
  for (const d of [dataDir, projectDir]) rmSync(d, { recursive: true, force: true })
})

/** The person types an address. */
async function go(path: string): Promise<void> {
  const bar = window.locator('.browser-address:visible')
  await bar.click()
  await bar.fill(base + path)
  await bar.press('Enter')
  await expect.poll(() => shown()).toBe(base + path)
  await expect.poll(() => js('document.readyState')).toBe('complete')
}

/** Run in the page on screen (or the one whose address starts with `url`), as the page. */
const js = (code: string, url = '', gesture = false): Promise<unknown> =>
  app.evaluate(
    async ({ BrowserWindow, webContents }, [c, u, g]) => {
      const views = BrowserWindow.getAllWindows()[0].contentView.children as Electron.WebContentsView[]
      const seen = views.filter((v) => v.webContents && v.getVisible() && /^http/.test(v.webContents.getURL()))
      const wc = u
        ? webContents.getAllWebContents().find((w) => w.getURL().startsWith(u as string))
        : seen.at(-1)?.webContents
      if (!wc) return 'no page'
      return wc.executeJavaScript(c as string, g as boolean).catch((e) => 'ERR ' + e)
    },
    [code, url, gesture] as const
  )
const shown = (): Promise<unknown> => js('location.href')

/** The person clicks a thing in the page on screen. */
async function press(id: string, meta = false): Promise<void> {
  const at = (await js(
    `(() => { const r = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return [r.x + 20, r.y + 10] })()`
  )) as [number, number]
  await app.evaluate(
    async ({ BrowserWindow }, [x, y, m]) => {
      const views = BrowserWindow.getAllWindows()[0].contentView.children as Electron.WebContentsView[]
      const wc = views.filter((v) => v.webContents && v.getVisible() && /^http/.test(v.webContents.getURL())).at(-1)!.webContents
      const mine = !wc.debugger.isAttached()
      if (mine) wc.debugger.attach('1.3')
      for (const type of ['mousePressed', 'mouseReleased'])
        await wc.debugger.sendCommand('Input.dispatchMouseEvent', {
          type, x, y, button: 'left', buttons: 1, clickCount: 1, modifiers: m ? 4 : 0
        })
      // The agent's tools attach their own.
      if (mine && !wc.isDestroyed()) wc.debugger.detach()
    },
    [at[0], at[1], meta] as const
  )
}
/** The person presses a key in the page on screen. */
const key = (keyCode: string, ...modifiers: ('meta' | 'shift' | 'control')[]): Promise<void> =>
  app.evaluate(
    ({ BrowserWindow }, [k, mods]) => {
      const views = BrowserWindow.getAllWindows()[0].contentView.children as Electron.WebContentsView[]
      const wc = views.filter((v) => v.webContents && v.getVisible() && /^http/.test(v.webContents.getURL())).at(-1)!.webContents
      wc.sendInputEvent({ type: 'keyDown', keyCode: k as string, modifiers: mods as never })
      wc.sendInputEvent({ type: 'keyUp', keyCode: k as string, modifiers: mods as never })
    },
    [keyCode, modifiers] as const
  )
/** The page of a tab opened behind has loaded: ⌃Tab in the moment the tab is drawn comes before the app counted it. */
const loaded = (path: string): Promise<void> =>
  expect.poll(() => js('document.readyState', base + path)).toBe('complete')
const tabs = (w: Page) => w.locator('.cbt-tab:visible')
const menu = (): Promise<string[]> =>
  app.evaluate(() =>
    (globalThis as unknown as { __menu: Electron.MenuItem[] }).__menu.map((i) => i.label).filter(Boolean)
  )
const pick = (...path: string[]): Promise<void> =>
  app.evaluate((_e, labels) => {
    let items = (globalThis as unknown as { __menu: Electron.MenuItem[] }).__menu
    let hit: Electron.MenuItem | undefined
    for (const l of labels) {
      hit = items.find((i) => i.label === l)
      items = hit?.submenu?.items ?? []
    }
    ;(hit as unknown as { click: () => void }).click()
  }, path)
/** The agent has done nothing for a while. */
const quiet = (): Promise<void> => window.waitForTimeout(AGENT_MS + 200)

async function shot(name: string): Promise<void> {
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  for (const theme of ['light', 'dark']) {
    await window.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
    await window.waitForTimeout(350)
    const win = (await window.screenshot()).toString('base64')
    const size = await window.evaluate(() => ({ w: innerWidth, h: innerHeight }))
    const pages = await app.evaluate(async ({ BrowserWindow }) => {
      const views = BrowserWindow.getAllWindows()[0].contentView.children as Electron.WebContentsView[]
      const out: { x: number; y: number; w: number; h: number; png: string }[] = []
      for (const v of views) {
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

const ask = 'Notification.requestPermission()'
const card = () => window.locator('.browser-bar.ask:not(.download):visible')

test('a site asks before it may show notifications, and only the person answers', async () => {
  expect(await js('Notification.permission')).toBe('denied')
  const said = js(ask, '', true)
  await expect(card()).toContainText('wants to')
  // Computer use is refused on it (lib/agent-guard.ts).
  await expect(card()).toHaveAttribute('data-agent-off')
  await shot('permission')
  // The plain yes on the right, the one that is kept before it (components/Answers.tsx).
  await expect(card().locator('button')).toHaveText(['', 'Don’t Allow', 'Always Allow', 'Only This Time'])
  await window.waitForTimeout(600)
  await card().getByText('Always Allow').click()
  expect(await said).toBe('granted')
  await expect(card()).toHaveCount(0)
  expect(await js('Notification.permission')).toBe('granted')
})

test('the lock takes it back, and the site asks again', async () => {
  await window.click('.browser-lock:visible')
  await expect.poll(menu).toContain('Notifications')
  expect(await menu()).toContain('A page on this Mac')
  await pick('Notifications', 'Ask')
  expect(await js('Notification.permission')).toBe('denied')
  const said = js(ask, '', true)
  await expect(card()).toBeVisible()
  await card().getByText('Don’t Allow').click()
  expect(await said).toBe('denied')
  // Kept: no second question.
  expect(await js(ask, '', true)).toBe('denied')
  await expect(card()).toHaveCount(0)
  await window.click('.browser-lock:visible')
  await pick('Notifications', 'Ask')
})

test('a yes in the first half second does not count, and "only this time" ends with the site', async () => {
  const said = js(ask, '', true)
  await expect(card()).toBeVisible()
  await window.evaluate(() => {
    for (const b of document.querySelectorAll<HTMLElement>('.browser-bar.ask button')) if (b.textContent === 'Only This Time') b.click()
  })
  await expect(card()).toBeVisible()
  await window.waitForTimeout(600)
  await card().getByText('Only This Time').click()
  expect(await said).toBe('granted')
  expect(await js('Notification.permission')).toBe('granted')
  await go('/three')
  expect(await js('Notification.permission')).toBe('granted')
  await window.locator('.browser-address:visible').fill(otherBase + '/frame')
  await window.locator('.browser-address:visible').press('Enter')
  await expect.poll(() => shown()).toBe(otherBase + '/frame')
  await go('/')
  expect(await js('Notification.permission')).toBe('denied')
})

test("a frame of another site and an agent's unseen page are refused without a question", async () => {
  const frame = await app.evaluate(async ({ webContents }, [b, a]) => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith(b))!
    return wc.mainFrame.framesInSubtree[1].executeJavaScript(a, true)
  }, [base, 'navigator.geolocation ? new Promise((r) => navigator.geolocation.getCurrentPosition(() => r("got"), (e) => r(e.code))) : "none"'] as const)
  expect(frame).toBe(1)
  await expect(card()).toHaveCount(0)
  const hidden = await window.evaluate((id) => window.cove.chatCreate(id), wsId)
  expect(await tool('browser_navigate', { url: base + '/three?unseen' }, hidden)).toContain('Now at')
  expect(await js(ask, base + '/three?unseen', true)).toBe('denied')
  await expect(card()).toHaveCount(0)
  // The same page, made for an agent, has what the person's has: its menu, its pop-up rule, its error page.
  const made = await app.evaluate(({ webContents }, u) => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith(u))!
    return ['context-menu', 'did-fail-load', 'did-create-window', 'page-favicon-updated', 'render-process-gone'].filter((e) => !wc.listenerCount(e))
  }, base + '/three?unseen')
  expect(made).toEqual([])
  const before = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
  await js("window.open('/three?pop', 'x', 'width=300,height=300')", base + '/three?unseen', true)
  await window.waitForTimeout(500)
  const wins = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.isVisible()))
  // It is there, hidden, until its chat is looked at.
  expect(wins.length).toBe(before + 1)
  expect(wins.every((v) => !v)).toBe(true)
  // The main window is the first one again for the tests after this.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.getParentWindow() && w.close()))
  await quiet()
})

test("the person's link opens a tab beside theirs; an agent's stays in its page", async () => {
  await press('blank')
  await expect(tabs(window)).toHaveCount(2)
  await expect.poll(() => shown()).toBe(base + '/two')
  await shot('tabs')
  await key('w', 'meta')
  await expect(tabs(window)).toHaveCount(1)
  await expect.poll(() => shown()).toBe(base + '/')
  await press('plain', true)
  await expect(tabs(window)).toHaveCount(2)
  // ⌘-click: behind.
  expect(await shown()).toBe(base + '/')
  await loaded('/three')
  await key('Tab', 'control')
  await expect.poll(() => shown()).toBe(base + '/three')
  await key('w', 'meta')
  await expect(tabs(window)).toHaveCount(1)
  await expect.poll(() => shown()).toBe(base + '/')
  await press('plain', true)
  await expect(tabs(window)).toHaveCount(2)
  await loaded('/three')
  await key('Tab', 'control')
  await expect.poll(() => shown()).toBe(base + '/three')
  await key('w', 'meta')
  await expect.poll(() => shown()).toBe(base + '/')
  await key('t', 'meta', 'shift')
  await expect.poll(() => shown()).toBe(base + '/three')
  await key('w', 'meta')
  await expect(tabs(window)).toHaveCount(1)

  await window.waitForTimeout(3200)
  expect(await tool('browser_click', { text: 'Watering guide' })).toContain('clicked')
  await expect.poll(() => shown()).toBe(base + '/two')
  await expect(tabs(window)).toHaveCount(1)
  await quiet()
  await go('/')
})

test('⌘F finds in the page and counts', async () => {
  await press('plain', true)
  await key('f', 'meta')
  const box = window.getByRole('textbox', { name: 'Find in page' })
  // The window itself has no focus in a quiet run.
  await expect.poll(() => box.evaluate((el) => el === document.activeElement)).toBe(true)
  await box.fill('tomatoes')
  await expect(window.locator('.browser-find-count')).toHaveText('1 of 3')
  await box.press('Enter')
  await expect(window.locator('.browser-find-count')).toHaveText('2 of 3')
  await box.press('Shift+Enter')
  await expect(window.locator('.browser-find-count')).toHaveText('1 of 3')
  await shot('find')
  await box.fill('potatoes')
  await expect(window.locator('.browser-find-count')).toHaveText('Not found')
  await box.press('Escape')
  await expect(box).toHaveCount(0)
})

const saved = (): string[] => {
  const dir = join(dataDir, 'Downloads')
  return existsSync(dir) ? readdirSync(dir).sort() : []
}
const row = (text: string) => window.locator('.browser-bar.download:visible', { hasText: text })

test("the person's download is saved at once; a program and an agent's wait for a yes", async () => {
  for (const b of await window.locator('.browser-bar.download:visible button[aria-label="Hide"]').all()) await b.click()
  rmSync(join(dataDir, 'Downloads'), { recursive: true, force: true })
  await quiet()
  await press('file')
  await expect(row('order.pdf')).toContainText('Saved in Downloads')
  expect(saved()).toEqual(['order.pdf'])
  // macOS checks what came from the web before it opens it.
  expect(execFileSync('xattr', [join(dataDir, 'Downloads', 'order.pdf')], { encoding: 'utf8' })).toContain('com.apple.quarantine')
  await press('tool')
  await expect(row('setup.command')).toContainText('can run programs')
  expect(saved()).toEqual(['order.pdf'])
  await shot('downloads')
  await row('setup.command').getByText('Don’t Save').click()
  await expect(row('setup.command')).toHaveCount(0)
  expect(readdirSync(join(dataDir, 'browser-downloads'))).toEqual([])

  // A link that opens a tab only to be a file: no empty tab stays behind.
  const open = await tabs(window).count()
  await press('blankfile')
  await expect(row('list.zip')).toContainText('Saved in Downloads')
  await expect(tabs(window)).toHaveCount(open)

  await window.waitForTimeout(3200)
  await tool('browser_click', { text: 'Order form (PDF)' })
  await expect(row('wants to save order.pdf')).toBeVisible()
  expect(saved()).toEqual(['list.zip', 'order.pdf'])
  await row('wants to save order.pdf').getByText('Save', { exact: true }).click()
  await expect.poll(saved).toEqual(['list.zip', 'order (1).pdf', 'order.pdf'])
  await quiet()
})

test('the page menu: a tab for a link, spelling, print, PDF', async () => {
  const open = (p: object): Promise<void> =>
    app.evaluate(({ webContents }, [u, params]) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL() === u)!
      wc.emit('context-menu', {}, {
        x: 10, y: 10, linkURL: '', srcURL: '', mediaType: 'none', selectionText: '', misspelledWord: '',
        dictionarySuggestions: [], isEditable: false, editFlags: {}, ...(params as object)
      })
    }, [base + '/', p] as const)
  const before = await tabs(window).count()
  await open({ linkURL: base + '/two' })
  expect(await menu()).toContain('Open Link in New Tab')
  await pick('Open Link in New Tab')
  await expect(tabs(window)).toHaveCount(before + 1)
  expect(await shown()).toBe(base + '/')
  await open({})
  expect(await menu()).toEqual(expect.arrayContaining(['Find in Page…', 'Print…', 'Save Page as PDF…']))
  await open({ isEditable: true, misspelledWord: 'tomatos', dictionarySuggestions: ['tomatoes'] })
  expect((await menu())[0]).toBe('tomatoes')
})

test('a page in full screen fills the window for the person only, and Esc leaves', async () => {
  const size = (): Promise<number[]> =>
    app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0]
      const v = (w.contentView.children as Electron.WebContentsView[]).filter(
        (x) => x.webContents && x.getVisible() && /^http/.test(x.webContents.getURL())
      )
      return [v.at(-1)!.getBounds().width, w.getContentBounds().width]
    })
  const [small, wide] = await size()
  expect(small).toBeLessThan(wide)
  await press('full')
  await expect.poll(async () => (await size())[0]).toBe(wide)
  await shot('full-screen')
  await key('Escape')
  await expect.poll(async () => (await size())[0]).toBe(small)
  await expect.poll(() => js('!!document.fullscreenElement')).toBe(false)
  await window.waitForTimeout(3200)
  await tool('browser_click', { text: 'Full screen' })
  await window.waitForTimeout(500)
  expect((await size())[0]).toBe(small)
})

test("clearing a site's data removes its cookies and no other site's", async () => {
  const names = (): Promise<string[]> =>
    app.evaluate(async ({ session }) =>
      (await session.fromPartition('persist:browser').cookies.get({})).map((c) => `${c.domain} ${c.name}`)
    )
  await app.evaluate(({ session, dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as never
    return session.fromPartition('persist:browser').cookies.set({ url: 'http://elsewhere.test/', name: 'stay', value: '1', expirationDate: 4e9 })
  })
  expect(await names()).toContain('127.0.0.1 basket')
  await quiet()
  await window.click('.browser-lock:visible')
  await app.evaluate(({ session }) => {
    // The reload afterwards sets it again: keep the page's answer out of this.
    ;(globalThis as Record<string, unknown>).__removed = []
    const c = session.fromPartition('persist:browser').cookies
    const rm = c.remove.bind(c)
    c.remove = (u, n) => ((globalThis as unknown as { __removed: string[] }).__removed.push(n), rm(u, n))
  })
  await pick('Clear What This Site Keeps…')
  await expect
    .poll(() => app.evaluate(() => (globalThis as unknown as { __removed: string[] }).__removed))
    .toEqual(['basket'])
  expect(await names()).toContain('elsewhere.test stay')
})
