import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test'
import { execFileSync } from 'child_process'
import { join } from 'path'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { createServer, Server } from 'http'
import type { AddressInfo } from 'net'

/**
 * The security review of the browser (.superagent/browser-parity/SECURITY-REVIEW.md), each fix in the real app:
 * one click is one download, a picked place is for one file, find words stay in their project, the site button
 * at every width, and a pop-up under a bar that names its site. Who may call a channel: main/browser-guards.test.ts.
 *
 * Local pages only. GUARD_SHOTS=<dir> keeps pictures, light and dark.
 */
const SHOTS = process.env.GUARD_SHOTS
const AGENT_MS = 700
/** One green dot. */
const ROSE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkyPtfDwAEOQHSW2Q2WQAAAABJRU5ErkJggg==', 'base64')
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
<button id="many" style="top:20px" onclick="for (let i = 0; i < 12; i++) setTimeout(() => { const a = document.createElement('a'); a.href = '/file' + i + '.pdf'; a.download = ''; a.click() }, i * 40)">All the forms</button>
<button id="sign" style="top:60px" onclick="window.pop = window.open('/account/sign-in?secret=1', 'x', 'width=460,height=420')">Continue with Garden</button>
<button id="cut" style="top:100px" onclick="window.open('/account/cut', 'y', 'width=460,height=420,noopener')">Without a link back</button>
<img id="pic" src="/rose.png" style="position:absolute;top:150px;left:20px;width:60px;height:60px">
<p style="position:absolute;top:240px;left:20px;width:300px">Tomatoes like sun. Water tomatoes in the morning.</p>`
const popup = (path: string): string => `<!doctype html><meta charset="utf-8"><title>Your bank</title>
<body style="margin:0;font:16px/1.5 -apple-system,sans-serif;color:#223;background:#fff"><div style="padding:36px 32px">
<h2 style="margin:0 0 6px">Garden account</h2><p style="margin:0 0 18px;color:#667">Sign in to carry on. ${path}</p>
<input placeholder="Email" style="display:block;box-sizing:border-box;width:100%;padding:10px;margin:0 0 10px;font:inherit;border:1px solid #ccd;border-radius:8px">
<button style="width:100%;padding:10px;font:inherit;border:0;border-radius:8px;background:#2b6e4f;color:#fff">Continue</button></div>`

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
    r.end(popup('Elsewhere.'))
  })
  otherBase = `http://localhost:${port}`
  ;[site, port] = await listen((q, r) => {
    if (q.url === '/rose.png') {
      r.writeHead(200, { 'content-type': 'image/png' })
      return r.end(ROSE)
    }
    if (q.url?.endsWith('.pdf')) {
      r.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': 5000, 'content-disposition': 'attachment' })
      return r.end(Buffer.alloc(5000, 1))
    }
    r.writeHead(200, { 'content-type': 'text/html' })
    r.end(q.url === '/' ? home() : popup(''))
  })
  base = `http://127.0.0.1:${port}`
  dataDir = mkdtempSync(join(tmpdir(), 'cove-guards-data-'))
  projectDir = mkdtempSync(join(tmpdir(), 'cove-guards-proj-'))
  writeFileSync(join(projectDir, 'README.md'), '# e2e\n')
  const urlFile = join(dataDir, 'mcp-url.txt')
  app = await electron.launch({
    // Playwright holds every page at light otherwise, and a dark pop-up bar is never seen.
    colorScheme: null,
    args: ['--use-mock-keychain', '--password-store=basic', join(__dirname, '..', 'out', 'main', 'index.js')],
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

const rows = () => window.locator('.browser-bar.download:visible')
const saved = (): string[] => {
  const dir = join(dataDir, 'Downloads')
  return existsSync(dir) ? readdirSync(dir).sort() : []
}

test('one click that starts twelve downloads saves one, asks for eight, says what did not start', async () => {
  await quiet()
  await press('many')
  await expect(rows().filter({ hasText: 'Saved in Downloads' })).toHaveCount(1)
  await expect(rows().filter({ hasText: 'wants to save' })).toHaveCount(8)
  await window.waitForTimeout(700)
  // Chromium hands over ten at most from one press; every one of them is accounted for.
  await expect(rows().filter({ hasText: 'Not started: this page has too many downloads open' })).toHaveCount(1)
  await expect(rows()).toHaveCount(10)
  expect(saved()).toHaveLength(1)
  await shot('many-downloads')
  for (let i = 0; i < 8; i++) await rows().getByText('Don’t Save').first().click()
  for (let i = 0; i < 2; i++) await rows().getByLabel('Hide').first().click()
  await expect(rows()).toHaveCount(0)
  expect(saved()).toHaveLength(1)
})

test('Save Image As asks for a place once and puts it there, marked as from the web', async () => {
  const to = join(dataDir, 'my rose.png')
  await app.evaluate(({ dialog }, p) => {
    const g = globalThis as unknown as { __asked: number }
    g.__asked = 0
    dialog.showSaveDialog = (async () => (g.__asked++, { canceled: false, filePath: p })) as never
  }, to)
  const saveAs = (where: 'page' | 'app'): Promise<void> =>
    app.evaluate(({ webContents, BrowserWindow }, [w, src]) => {
      const wc = w === 'app' ? BrowserWindow.getAllWindows()[0].webContents : webContents.getAllWebContents().find((x) => x.getURL() === src)!
      wc.emit('context-menu', {}, {
        x: 10, y: 10, linkURL: '', srcURL: src + 'rose.png', mediaType: 'image', selectionText: '', misspelledWord: '',
        dictionarySuggestions: [], isEditable: false, editFlags: {}
      })
    }, [where, base + '/'] as const)
  await saveAs('page')
  await pick('Save Image As…')
  await expect(rows()).toContainText('my rose.png')
  await expect(rows()).toContainText('Saved in cove-guards-data')
  const mark = (f: string): string => execFileSync('xattr', [f], { encoding: 'utf8' })
  expect(mark(to)).toContain('com.apple.quarantine')
  await rows().getByLabel('Hide').click()
  expect(existsSync(to)).toBe(true)
  // The same from the app's own window (a picture in a reply): it used to ask a second time.
  rmSync(to)
  await saveAs('app')
  await pick('Save Image As…')
  await expect.poll(() => existsSync(to)).toBe(true)
  expect(mark(to)).toContain('com.apple.quarantine')
  expect(await app.evaluate(() => (globalThis as unknown as { __asked: number }).__asked)).toBe(2)
  // The page asking for the same file afterwards gets the usual question, not the picked place.
  await window.waitForTimeout(3200)
  await js("(() => { const a = document.createElement('a'); a.href = '/rose.png'; a.download = ''; a.click() })()")
  await expect(rows()).toContainText('wants to save rose.png')
  await rows().getByText('Don’t Save').click()
})

test('the site button is there at every width, for the mouse and the keyboard', async () => {
  const bar = window.locator('.browser-toolbar:visible')
  const lock = window.locator('.browser-lock:visible')
  const seen: string[] = []
  for (const w of [1500, 1200, 1000, 900, 820]) {
    await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 900), w)
    await window.waitForTimeout(500)
    await expect(lock).toHaveCount(1)
    const [b, l, a] = await Promise.all([bar.boundingBox(), lock.boundingBox(), window.locator('.browser-address:visible').boundingBox()])
    seen.push(`${w}: bar ${Math.round(b!.width)}, lock ${Math.round(l!.width)}, address ${Math.round(a!.width)}`)
    expect(l!.width).toBeGreaterThanOrEqual(20)
    expect(l!.x).toBeGreaterThanOrEqual(b!.x)
    expect(l!.x + l!.width).toBeLessThanOrEqual(a!.x + 1)
    expect(a!.x + a!.width).toBeLessThanOrEqual(b!.x + b!.width + 1)
    // Something of the address can be read: at 820, the smallest here, it was an empty 20.
    expect.soft(a!.width, `address at ${w}`).toBeGreaterThan(w > 820 ? 75 : 40)
    await app.evaluate(() => void ((globalThis as unknown as { __menu: unknown[] }).__menu = []))
    await lock.focus()
    await window.keyboard.press('Enter')
    await expect.poll(menu).toContain('Notifications')
    if (w <= 1000) await shot(`narrow-${w}`)
  }
  console.log('SITE BUTTON', seen.join(' | '))
  // Narrower than any window makes it: the bar's last two steps.
  for (const width of [340, 210]) {
    await window.evaluate((n) => {
      const p = document.querySelector<HTMLElement>('.browser-toolbar')!
      p.style.maxWidth = n + 'px'
    }, width)
    await window.waitForTimeout(300)
    await expect(bar).toHaveClass(width === 210 ? /tiny/ : /tighter/)
    await expect(lock).toHaveCount(1)
    expect((await lock.boundingBox())!.width).toBeGreaterThanOrEqual(20)
    await shot(`narrow-bar-${width}`)
  }
  await window.evaluate(() => (document.querySelector<HTMLElement>('.browser-toolbar')!.style.maxWidth = ''))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1500, 900))
  await window.waitForTimeout(400)
})

test('find words stay in their project', async () => {
  const box = window.getByRole('textbox', { name: 'Find in page' })
  await press('pic')
  await key('f', 'meta')
  await box.fill('tomatoes')
  await expect(window.locator('.browser-find-count')).toHaveText('1 of 2')
  await box.press('Escape')
  await key('f', 'meta')
  await expect(box).toHaveValue('tomatoes')
  await box.press('Escape')
  const second = mkdtempSync(join(tmpdir(), 'cove-guards-second-'))
  try {
    await window.evaluate(async (p) => {
      const tree = await window.cove.storeTree()
      await window.cove.chatCreate((await window.cove.createWorkspace(tree[0].id, 'second-project', p)).workspaceId)
    }, second)
    await window.reload()
    await window.click('.sidebar-item:has-text("e2e-project")')
    if (!(await window.locator('.browser-address:visible').count())) await window.click('.toolbar-btn[data-tab="browser"]:visible')
    await go('/')
    await press('pic')
    await key('f', 'meta')
    await box.fill('tomatoes')
    await box.press('Escape')
    await window.click('.sidebar-item:has-text("second-project")')
    if (!(await window.locator('.browser-address:visible').count())) await window.click('.toolbar-btn[data-tab="browser"]:visible')
    await go('/')
    await press('pic')
    await key('f', 'meta')
    await expect(box.filter({ visible: true })).toHaveValue('')
    await box.filter({ visible: true }).press('Escape')
    await window.click('.sidebar-item:has-text("e2e-project")')
    await press('pic')
    await key('f', 'meta')
    await expect(box.filter({ visible: true })).toHaveValue('tomatoes')
    await box.filter({ visible: true }).press('Escape')
  } finally {
    rmSync(second, { recursive: true, force: true })
  }
})

/** The pop-up window: its bar (our page), the site's view under it. */
const pop = <T>(code: string, where: 'bar' | 'page' = 'bar'): Promise<T> =>
  app.evaluate(async ({ BrowserWindow }, [c, w]) => {
    const win = BrowserWindow.getAllWindows().find((x) => x.getParentWindow())
    if (!win) return 'no window' as never
    const view = win.contentView.children.at(-1) as Electron.WebContentsView
    return (w === 'bar' ? win.webContents : view.webContents).executeJavaScript(c, true).catch((e) => 'ERR ' + e)
  }, [code, where] as const) as Promise<T>
const barSays = (): Promise<string> => pop("document.getElementById('site').textContent + '|' + document.getElementById('path').textContent")
const popTitle = (): Promise<string> =>
  app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((x) => x.getParentWindow())?.getTitle() ?? '')
const pops = (): Promise<number> => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((x) => x.getParentWindow()).length)

/** The bar in light and dark; a picture of each when GUARD_SHOTS names a folder. */
async function popShot(name: string): Promise<void> {
  for (const theme of ['light', 'dark'] as const) {
    await tool('app_set_setting', { setting: 'theme', value: theme })
    await expect.poll(() => pop('getComputedStyle(document.body).backgroundColor')).toBe(theme === 'dark' ? 'rgb(30, 31, 36)' : 'rgb(243, 243, 245)')
    if (!SHOTS) continue
    const parts = await app.evaluate(async ({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((x) => x.getParentWindow())!
      await new Promise((r) => setTimeout(r, 500))
      const view = win.contentView.children.at(-1) as Electron.WebContentsView
      const b = view.getBounds()
      const size = win.getContentBounds()
      return [
        { x: 0, y: 0, w: size.width, h: size.height, png: (await win.webContents.capturePage()).toPNG().toString('base64') },
        { x: b.x, y: b.y, w: b.width, h: b.height, png: (await view.webContents.capturePage()).toPNG().toString('base64') }
      ]
    })
    const json = join(SHOTS, `${name}-${theme}.json`)
    writeFileSync(json, JSON.stringify(parts))
    execFileSync('python3', [join(__dirname, '..', 'scripts', '_compose-layers.py'), json, join(SHOTS, `${name}-${theme}.png`)])
    rmSync(json)
  }
  await tool('app_set_setting', { setting: 'theme', value: 'light' })
}

test("a pop-up says whose page it is, in a bar the page cannot reach, and follows it", async () => {
  await quiet()
  await js('1')
  await press('sign')
  await expect.poll(pops).toBe(1)
  const host = base.slice(7)
  await expect.poll(barSays).toBe(`${host}|/account/sign-in`)
  // The page is called "Your bank"; the window is not.
  expect(await popTitle()).toBe(host)
  await popShot('popup')
  // It keeps its link to the page that opened it.
  expect(await pop('!!window.opener', 'page')).toBe(true)
  // The bar's page has nothing of ours, and the page is wholly below it.
  expect(await pop("typeof window.cove + typeof require")).toBe('undefinedundefined')
  const place = (): Promise<number[]> =>
    app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((x) => x.getParentWindow())!
      const b = win.contentView.children.at(-1)!.getBounds()
      const c = win.getContentBounds()
      return [b.x, b.y, b.width - c.width, b.y + b.height - c.height]
    })
  expect(await place()).toEqual([0, 38, 0, 0])
  await pop('document.documentElement.requestFullscreen().catch(() => 0).then(() => 1)', 'page')
  await window.waitForTimeout(300)
  expect(await place()).toEqual([0, 38, 0, 0])
  await pop('document.title = "accounts.example.com"', 'page')
  await window.waitForTimeout(100)
  expect(await popTitle()).toBe(host)
  // To another site: the bar goes along.
  await pop(`void (location.href = ${JSON.stringify(otherBase + '/elsewhere')})`, 'page')
  await expect.poll(barSays).toBe(`${otherBase.slice(7)}|/elsewhere`)
  expect(await popTitle()).toBe(otherBase.slice(7))
  await pop('history.pushState({}, "", "/moved")', 'page')
  await expect.poll(barSays).toBe(`${otherBase.slice(7)}|/moved`)
  await pop('void setTimeout(() => window.close(), 50)', 'page')
  await expect.poll(pops).toBe(0)
  expect(await shown()).toBe(base + '/')
})

test('a real site over plain http and a very long name: the warning and the end of the name stay in view', async () => {
  // No network: the names are answered by this session's own handler.
  await app.evaluate(({ session }) => {
    session.fromPartition('persist:browser').protocol.handle('http', (q) =>
      new URL(q.url).hostname.endsWith('.test')
        ? new Response('<!doctype html><title>Accounts</title><h2 style="font-family:sans-serif;padding:20px">Sign in</h2>', { headers: { 'content-type': 'text/html' } })
        : session.fromPartition('persist:browser').fetch(q, { bypassCustomProtocolHandlers: true })
    )
  })
  await press('sign')
  await expect.poll(pops).toBe(1)
  const long = 'accounts.garden-shop.com.sign-in.secure-session.customer-area.example.test'
  await pop(`void (location.href = 'http://${long}/login')`, 'page')
  await expect.poll(barSays).toBe(`${long}|/login`)
  expect(await pop("document.getElementById('say').textContent")).toBe('Not secure')
  const end = await pop<number[]>("(() => { const n = document.getElementById('name').getBoundingClientRect(), s = document.getElementById('site').getBoundingClientRect(); return [n.left - s.left, n.right - s.right, innerWidth - s.right] })()")
  expect(end[0]).toBeLessThan(0)
  expect(Math.abs(end[1])).toBeLessThan(1)
  expect(end[2]).toBeGreaterThan(0)
  await popShot('popup-not-secure')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.getParentWindow() && w.close()))
  await expect.poll(pops).toBe(0)
  // The toolbar's lock and the site menu say the same about a name that only begins like this Mac's.
  await window.locator('.browser-address:visible').fill('http://localhost.example.test/')
  await window.locator('.browser-address:visible').press('Enter')
  await expect(window.locator('.browser-lock.open:visible')).toBeVisible()
  await window.click('.browser-lock:visible')
  await expect.poll(menu).toContain('Not secure: others can read what you type here')
  await app.evaluate(({ session }) => session.fromPartition('persist:browser').protocol.unhandle('http'))
  await go('/')
  await expect(window.locator('.browser-lock.open:visible')).toHaveCount(0)
})

test('a pop-up opened without a link back has the same bar', async () => {
  await quiet()
  await press('cut')
  await expect.poll(pops).toBe(1)
  await expect.poll(barSays).toBe(`${base.slice(7)}|/account/cut`)
  expect(await pop('window.opener === null', 'page')).toBe(true)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.getParentWindow() && w.close()))
})
