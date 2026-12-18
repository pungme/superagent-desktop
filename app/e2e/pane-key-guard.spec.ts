import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { createServer, Server } from 'http'

/**
 * "Sometimes when I'm typing, the text box steals my focus and I don't type anymore."
 * A page in the browser pane takes the keyboard by itself (a load, a reload, its own autofocus).
 * The app gives it straight back to the message box, and any key that reached the page before
 * that is typed into the message box instead of being lost (main/pane-key-guard.ts).
 *
 * Keys are delivered the way the OS delivers them: to whichever webContents has the keyboard,
 * `before-input-event` first (emitted here, since `sendInputEvent` skips that event), then the key
 * itself unless a listener prevented it.
 */
let app: ElectronApplication
let window: Page
let userDataDir: string
let projectDir: string
let site: Server
let siteUrl = ''

test.beforeAll(async () => {
  site = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end('<!doctype html><title>keys</title><input id="q" autofocus><p>page</p>')
  })
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()))
  const a = site.address()
  siteUrl = `http://127.0.0.1:${typeof a === 'object' && a ? a.port : 0}/`
  userDataDir = mkdtempSync(join(tmpdir(), 'cove-keys-data-'))
  projectDir = mkdtempSync(join(tmpdir(), 'cove-keys-proj-'))
  writeFileSync(join(projectDir, 'README.md'), '# e2e\n')
  app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: userDataDir,
      COVE_E2E_PROJECT: projectDir,
      NODE_ENV: 'production'
    }
  })
  window = await app.firstWindow()
  await window.waitForLoadState('domcontentloaded')
  await window.evaluate(() => {
    localStorage.setItem('cove.onboarded', '1')
    localStorage.setItem('cove.connectionsOffered', '1')
  })
  await window.reload()
  await window.waitForSelector('.sidebar', { timeout: 20_000 })
  await window.evaluate(async () => {
    const tree = await window.cove.storeTree()
    const ws = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!
    await window.cove.chatCreate(ws.id)
  })
  await window.click('.sidebar-item:has-text("e2e-project")')
  await window.waitForSelector('textarea.easy-input:visible', { timeout: 20_000 })
  await window.click('.workspace-toolbar:visible .toolbar-btn:has-text("Browser")')
  const address = window.locator('.browser-address:visible')
  await expect(address).toBeVisible({ timeout: 10_000 })
  await address.fill(siteUrl)
  await address.press('Enter')
  await expect
    .poll(() =>
      app.evaluate(
        ({ webContents }, u) =>
          webContents.getAllWebContents().some((w) => w.getURL().startsWith(u) && !w.isLoading()),
        siteUrl
      )
    )
    .toBe(true)
  // The OS's side of typing, in main: the key goes to whichever contents has the keyboard.
  await app.evaluate(({ webContents, BrowserWindow }, u) => {
    const g = globalThis as Record<string, unknown>
    const shell = BrowserWindow.getAllWindows()[0].webContents
    const pane = (): Electron.WebContents =>
      webContents.getAllWebContents().find((w) => w.getURL().startsWith(u))!
    let holder: 'shell' | 'pane' = 'shell'
    // First in line, so the app's own listeners (which may hand the keyboard back) run after.
    shell.prependListener('focus', () => (holder = 'shell'))
    pane().prependListener('focus', () => (holder = 'pane'))
    const deliver = (to: Electron.WebContents, key: string): void => {
      for (const type of ['keyDown', 'keyUp'] as const) {
        let prevented = false
        const ev = { preventDefault: () => (prevented = true) }
        to.emit('before-input-event', ev, { type, key, code: '', shift: false, control: false, alt: false, meta: false, isAutoRepeat: false })
        if (prevented) continue
        const keyCode = key === ' ' ? 'Space' : key
        to.sendInputEvent({ type, keyCode })
        if (type === 'keyDown' && key.length === 1) to.sendInputEvent({ type: 'char', keyCode: key })
      }
    }
    g.__keys = {
      holder: () => holder,
      focusShell: () => shell.focus(),
      steal: () => pane().focus(),
      clickPage: () => pane().emit('input-event', {}, { type: 'mouseDown' }),
      type: (text: string) => {
        for (const ch of text) deliver(holder === 'pane' ? pane() : shell, ch)
      },
      typeIntoPane: (text: string) => {
        for (const ch of text) deliver(pane(), ch)
      }
    }
  }, siteUrl)
})

test.afterAll(async () => {
  await app?.close()
  site?.close()
  for (const d of [userDataDir, projectDir]) rmSync(d, { recursive: true, force: true })
})

type Keys = {
  holder: () => string
  focusShell: () => void
  steal: () => void
  clickPage: () => void
  type: (t: string) => void
  typeIntoPane: (t: string) => void
}
const keys = <K extends keyof Keys>(fn: K, ...args: Parameters<Keys[K]>): Promise<unknown> =>
  app.evaluate(
    (_e, [f, a]) =>
      ((globalThis as unknown as { __keys: Record<string, (...x: unknown[]) => unknown> }).__keys[
        f as string
      ](...(a as unknown[]))),
    [fn, args] as const
  )
const box = (): ReturnType<Page['locator']> => window.locator('textarea.easy-input:visible').first()
const pageField = (): Promise<string> =>
  app.evaluate(
    ({ webContents }, u) =>
      webContents
        .getAllWebContents()
        .find((w) => w.getURL().startsWith(u))!
        .executeJavaScript('document.querySelector("#q").value'),
    siteUrl
  ) as Promise<string>

test('a page taking the keyboard mid-sentence loses no key and hands the keyboard back', async () => {
  await box().click()
  await box().fill('')
  await keys('focusShell')
  await keys('type', 'hello ')
  await expect(box()).toHaveValue('hello ')
  // The page takes the keyboard (what a load does) and keys land in it before it is handed back.
  await keys('steal')
  await keys('typeIntoPane', 'wor')
  await keys('type', 'ld')
  await expect(box()).toHaveValue('hello world')
  expect(await pageField()).toBe('')
  expect(await keys('holder')).toBe('shell')
  // A real reload of the page while typing, keys going on throughout.
  await keys('type', ' and')
  await app.evaluate(({ webContents }, u) => {
    webContents.getAllWebContents().find((w) => w.getURL().startsWith(u))!.reload()
  }, siteUrl)
  for (const w of [' more', ' keys', ' after']) {
    await keys('type', w)
    await window.waitForTimeout(40)
  }
  await expect(box()).toHaveValue('hello world and more keys after')
  expect(await pageField()).toBe('')
})

test('a page the person clicked keeps the keyboard', async () => {
  await box().fill('')
  await keys('focusShell')
  await keys('type', 'x')
  await keys('clickPage')
  await keys('steal')
  await keys('typeIntoPane', 'abc')
  await expect.poll(pageField).toBe('abc')
  await expect(box()).toHaveValue('x')
})
