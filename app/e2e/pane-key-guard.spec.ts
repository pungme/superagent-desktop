import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, writeFileSync, rmSync, existsSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { createServer, Server } from 'http'
import type { AddressInfo } from 'net'

/**
 * "Sometimes superagent is hijacking textfield from me while typing": the keyboard stays where the
 * person last clicked or typed, whatever pages and agents do (main/keyboard-owner.ts).
 *
 * A quiet run has no window on screen, so macOS never gives anything the keyboard. That one part is
 * modelled here: which page holds it, that `focus()` moves it, and that a person's click moves it
 * just BEFORE the page hears of the click. Everything else is real: the clicks (hit-tested by
 * Chromium, frames from other sites included), the keys, the agent's tools over MCP.
 */
const OUT = process.env.COVE_E2E_OUT ?? 'out'
let app: ElectronApplication
let window: Page
let userDataDir: string
let projectDir: string
let site: Server
let other: Server
let siteUrl = ''
let mcpUrl = ''
let wsId = ''
let chatId = ''

const listen = async (html: () => string): Promise<[Server, string]> => {
  const s = createServer((_q, r) => {
    r.writeHead(200, { 'content-type': 'text/html' })
    r.end(html())
  })
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()))
  return [s, String((s.address() as AddressInfo).port)]
}

async function tool(name: string, args: object = {}, chat = chatId): Promise<string> {
  const r = await fetch(
    `${mcpUrl}?ws=${encodeURIComponent(wsId)}&chat=${encodeURIComponent(chat)}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream'
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args }
      })
    }
  )
  return r.text()
}

test.beforeAll(async () => {
  let port = ''
  ;[other, port] = await listen(
    () => '<!doctype html><body style="margin:0"><input id="in" style="width:200px;height:60px">'
  )
  const frame = `http://localhost:${port}/`
  ;[site, port] = await listen(
    () => `<!doctype html><title>keys</title><body style="margin:0">
<input id="q" autofocus style="position:absolute;left:0;top:0;width:200px;height:40px">
<input id="z" aria-label="zed" style="position:absolute;left:0;top:60px;width:200px;height:40px">
<iframe src="${frame}" style="position:absolute;left:0;top:120px;width:220px;height:80px;border:0"></iframe>`
  )
  siteUrl = `http://127.0.0.1:${port}/`
  userDataDir = mkdtempSync(join(tmpdir(), 'cove-keys-data-'))
  projectDir = mkdtempSync(join(tmpdir(), 'cove-keys-proj-'))
  writeFileSync(join(projectDir, 'README.md'), '# e2e\n')
  const urlFile = join(userDataDir, 'mcp-url.txt')
  app = await electron.launch({
    args: [join(__dirname, '..', OUT, 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: userDataDir,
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
  await window.click('.sidebar-item:has-text("e2e-project")')
  await window.waitForSelector('textarea.easy-input:visible', { timeout: 20_000 })
  await window.click('.toolbar-btn[data-tab="browser"]:visible')
  await expect(window.locator('.browser-address:visible')).toBeVisible({ timeout: 10_000 })
  // What macOS does with the keyboard, for every page there is and will be.
  await app.evaluate(({ app: electronApp, webContents, BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    const shell = win.webContents
    const os = {
      holder: shell as Electron.WebContents,
      front: true,
      calls: [] as string[],
      to(c: Electron.WebContents) {
        if (os.holder === c) return
        os.holder = c
        c.emit('focus')
      }
    }
    ;(globalThis as Record<string, unknown>).__os = os
    win.isFocused = () => os.front
    const wire = (c: Electron.WebContents): void => {
      c.focus = () => {
        os.calls.push(c === shell ? 'app' : 'page')
        os.to(c)
      }
      c.isFocused = () => os.front && os.holder === c
    }
    webContents.getAllWebContents().forEach(wire)
    electronApp.on('web-contents-created', (_e, c) => wire(c))
  })
  expect(await tool('browser_navigate', { url: siteUrl })).toContain('Now at')
  // The app attaches its debugger on the agent's first action; the person's clicks below share it.
  expect(await tool('browser_click', { text: 'zed' })).toContain('clicked at')
})

test.afterAll(async () => {
  await app?.close()
  site?.close()
  other?.close()
  for (const d of [userDataDir, projectDir]) rmSync(d, { recursive: true, force: true })
})

type Os = {
  holder: Electron.WebContents
  front: boolean
  calls: string[]
  to: (c: Electron.WebContents) => void
}

/** The person types: each key goes to whichever page holds the keyboard at that moment. */
const type = async (text: string): Promise<void> => {
  for (const ch of text) {
    await app.evaluate((_e, key) => {
      const { holder } = (globalThis as unknown as { __os: Os }).__os
      const keyCode = key === ' ' ? 'Space' : key
      holder.sendInputEvent({ type: 'keyDown', keyCode })
      holder.sendInputEvent({ type: 'char', keyCode: key })
      holder.sendInputEvent({ type: 'keyUp', keyCode })
    }, ch)
    await window.waitForTimeout(15)
  }
}
/** The person clicks in the page: it has the keyboard first, then hears of the click. */
const clickPage = (x: number, y: number): Promise<void> =>
  app.evaluate(
    async ({ webContents }, [u, px, py]) => {
      const c = webContents.getAllWebContents().find((w) => w.getURL().startsWith(u as string))!
      ;(globalThis as unknown as { __os: Os }).__os.to(c)
      for (const t of ['mousePressed', 'mouseReleased'])
        await c.debugger.sendCommand('Input.dispatchMouseEvent', {
          type: t,
          x: px,
          y: py,
          button: 'left',
          buttons: 1,
          clickCount: 1
        })
    },
    [siteUrl, x, y] as const
  )
/** A page takes the keyboard by itself, as one does when it loads. */
const steal = (u = siteUrl): Promise<void> =>
  app.evaluate(({ webContents }, url) => {
    const c = webContents.getAllWebContents().find((w) => w.getURL().startsWith(url))!
    ;(globalThis as unknown as { __os: Os }).__os.to(c)
  }, u)
const front = (on: boolean): Promise<void> =>
  app.evaluate(({ BrowserWindow }, v) => {
    const os = (globalThis as unknown as { __os: Os }).__os
    os.front = v
    os.calls = []
    BrowserWindow.getAllWindows()[0].emit(v ? 'focus' : 'blur')
  }, on)
const holder = (): Promise<string> =>
  app.evaluate(({ BrowserWindow }) =>
    (globalThis as unknown as { __os: Os }).__os.holder ===
    BrowserWindow.getAllWindows()[0].webContents
      ? 'app'
      : 'page'
  )
const field = (id: string, frame = false): Promise<string> =>
  app.evaluate(
    ({ webContents }, [u, i, f]) => {
      const c = webContents.getAllWebContents().find((w) => w.getURL().startsWith(u as string))!
      const root = f ? c.mainFrame.framesInSubtree[1] : c.mainFrame
      return root.executeJavaScript(`document.getElementById("${i}").value`) as Promise<string>
    },
    [siteUrl, id, frame] as const
  )
const box = (): ReturnType<Page['locator']> => window.locator('textarea.easy-input:visible').first()

/** The person clicks in the message box and starts from empty fields. */
const startInBox = async (): Promise<void> => {
  await app.evaluate(({ BrowserWindow }) => {
    const os = (globalThis as unknown as { __os: Os }).__os
    os.front = true
    os.to(BrowserWindow.getAllWindows()[0].webContents)
  })
  await box().click()
  await box().fill('')
  await app.evaluate(async ({ webContents }, u) => {
    const c = webContents.getAllWebContents().find((w) => w.getURL().startsWith(u))!
    for (const f of c.mainFrame.framesInSubtree)
      await f.executeJavaScript('document.querySelectorAll("input").forEach((i) => (i.value = ""))')
  }, siteUrl)
}

test('typing in the app, then clicking a field on the page: the page keeps the keyboard', async () => {
  await startInBox()
  await type('hi')
  await clickPage(20, 20)
  await window.waitForTimeout(120)
  await type('page text')
  expect(await field('q')).toBe('page text')
  await expect(box()).toHaveValue('hi')
  expect(await holder()).toBe('page')
})

test('the same for a field inside a frame from another site', async () => {
  await startInBox()
  await type('hi')
  await clickPage(20, 140)
  await window.waitForTimeout(120)
  await app.evaluate(({ webContents }, u) => {
    // sendInputEvent only reaches the main frame: type through the debugger, as Chromium routes it.
    const c = webContents.getAllWebContents().find((w) => w.getURL().startsWith(u))!
    return c.debugger.sendCommand('Input.insertText', { text: 'in frame' })
  }, siteUrl)
  expect(await holder()).toBe('page')
  expect(await field('in', true)).toBe('in frame')
  await expect(box()).toHaveValue('hi')
})

test('a page taking the keyboard mid-sentence loses no key and hands it back', async () => {
  await startInBox()
  await type('hello ')
  await steal()
  await type('wor')
  await type('ld')
  await expect(box()).toHaveValue('hello world')
  await app.evaluate(({ webContents }, u) => {
    webContents
      .getAllWebContents()
      .find((w) => w.getURL().startsWith(u))!
      .reload()
  }, siteUrl)
  await type(' and more')
  await expect(box()).toHaveValue('hello world and more')
  expect(await field('q')).toBe('')
  expect(await holder()).toBe('app')
})

test('a pause to think does not give the message box away', async () => {
  await startInBox()
  await type('first ')
  await window.waitForTimeout(2600)
  await steal()
  await window.waitForTimeout(100)
  await type('second')
  await expect(box()).toHaveValue('first second')
  expect(await field('q')).toBe('')
})

test("an agent's click in the page is not the person's", async () => {
  await startInBox()
  await type('keep ')
  expect(await tool('browser_click', { text: 'zed' })).toContain('clicked at')
  await steal()
  await window.waitForTimeout(100)
  await type('going')
  await expect(box()).toHaveValue('keep going')
  expect(await field('z')).toBe('')
})

test('the page of an agent working out of sight does not take it either', async () => {
  const hidden = await window.evaluate((ws) => window.cove.chatCreate(ws), wsId)
  const url = siteUrl.replace('127.0.0.1', 'localhost')
  expect(await tool('browser_navigate', { url }, hidden)).toContain('Now at')
  await startInBox()
  await type('still ')
  await steal(url)
  await type('here')
  await expect(box()).toHaveValue('still here')
  expect(await holder()).toBe('app')
})

test('an agent waits for a pause before it acts in the page the person is typing in', async () => {
  await startInBox()
  await clickPage(20, 20)
  await type('my ')
  const click = tool('browser_click', { text: 'zed' })
  for (const w of ['own ', 'words ', 'whole']) {
    await type(w)
    await window.waitForTimeout(300)
  }
  expect(await field('q')).toBe('my own words whole')
  expect(await field('z')).toBe('')
  expect(await click).toContain('clicked at')
})

test('in another app: nothing takes focus, and coming back the page field still has it', async () => {
  await startInBox()
  await clickPage(20, 20)
  await type('a')
  await window.waitForTimeout(2600)
  await front(false)
  expect(await tool('browser_click', { text: 'zed' })).toContain('clicked at')
  await window.waitForTimeout(3200)
  // webContents.focus() raises the window over the app in front: it must not be called at all.
  expect(await app.evaluate(() => (globalThis as unknown as { __os: Os }).__os.calls)).toEqual([])
  await front(true)
  await window.waitForTimeout(600)
  expect(await holder()).toBe('page')
})
