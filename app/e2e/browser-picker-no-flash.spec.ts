import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test'
import { join } from 'path'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { createServer, Server } from 'http'
import type { AddressInfo } from 'net'

/**
 * 2026-12-19, "why when click this, the browser flashes and it show agent is browsing. why?"
 * Opening the browser picker (the Superagent / Brave menu at the left of the pane's bar):
 *
 * 1. must not flash: the still of the page is on screen BEFORE the live page comes down
 *    (it used to come down first and the still landed frames later, a blank pane between);
 * 2. must not reveal a "Claude is browsing" pill: that pill sat over the page, under the
 *    native view, so it only ever showed when a menu took the page down, and it lit for any
 *    chat of the project. It is now in the bar, for this pane's own agent only.
 *
 * The picker needs a second browser installed (Brave/Chrome/Edge) to open. PICKER_URL=<url>
 * opens a real page (the person's was portal.wepush.com/#/health); PICKER_SHOTS=<dir> saves
 * light and dark shots of the open picker.
 */
const SECOND_BROWSER = [
  '/Applications/Brave Browser.app',
  '/Applications/Google Chrome.app',
  '/Applications/Microsoft Edge.app'
].some((p) => existsSync(p))
test.skip(!SECOND_BROWSER, 'needs a second browser for the picker to open')

let app: ElectronApplication
let window: Page
let userDataDir: string
let projectDir: string
let mcpUrl: string
let wsId: string
/** The chat on screen, whose picker is opened. */
let chatA: string
/** Another chat of the same project, whose agent browses meanwhile. */
let chatB: string

/** A real agent tool call through the app's MCP endpoint, as that chat's agent. */
async function tool(
  chat: string,
  name: string,
  args: Record<string, unknown> = {}
): Promise<string> {
  const res = await fetch(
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
  const text = await res.text()
  const json = text.startsWith('{')
    ? text
    : text
        .split('\n')
        .find((l) => l.startsWith('data: '))!
        .slice(6)
  const msg = JSON.parse(json) as {
    result?: { isError?: boolean; content: { text?: string; data?: string }[] }
    error?: { message: string }
  }
  if (msg.error) throw new Error(msg.error.message)
  const out = msg.result!.content.map((c) => c.text ?? c.data ?? '').join('\n')
  if (msg.result!.isError) throw new Error(out)
  return out
}

/** The page shown: PICKER_URL, or a local one (set in beforeAll). */
let PAGE = process.env.PICKER_URL ?? ''
let site: Server | undefined

test.beforeAll(async () => {
  userDataDir = mkdtempSync(join(tmpdir(), 'cove-e2e-picker-'))
  projectDir = mkdtempSync(join(tmpdir(), 'cove-e2e-picker-proj-'))
  writeFileSync(join(projectDir, 'README.md'), '# e2e\n')
  if (!PAGE) {
    site = createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.end(
        '<!doctype html><title>Health</title><body style="margin:0;background:#2a6;font:32px system-ui;color:#fff"><h1 style="padding:40px">Health</h1></body>'
      )
    })
    await new Promise<void>((r) => site!.listen(0, '127.0.0.1', () => r()))
    PAGE = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`
  }
  const urlFile = join(userDataDir, 'mcp-url.txt')
  app = await electron.launch({
    args: [join(__dirname, '..', process.env.PICKER_OUT ?? 'out', 'main', 'index.js')],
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
    localStorage.setItem('cove.stripApps.v1', '{"builtins":["browser"],"removed":[]}')
  })
  await window.reload()
  await window.waitForSelector('.sidebar', { timeout: 20_000 })
  await expect.poll(() => existsSync(urlFile)).toBe(true)
  mcpUrl = readFileSync(urlFile, 'utf8')
  const made = await window.evaluate(async () => {
    const tree = await window.cove.storeTree()
    const ws = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!
    const b = await window.cove.chatCreate(ws.id)
    const a = await window.cove.chatCreate(ws.id)
    return { wsId: ws.id, a, b }
  })
  wsId = made.wsId
  chatA = made.a
  chatB = made.b
  // The hidden window of a quiet run counts as "the person is in another app", and then the
  // page stays out of the window. Say the person is here, as when they click the picker.
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]
    w.setSize(1440, 900)
    w.isFocused = () => true
    w.emit('focus')
  })
  await window.click('.sidebar-item:has-text("e2e-project")')
})

test.afterAll(async () => {
  await app?.close()
  site?.close()
  await new Promise((r) => setTimeout(r, 1500))
  for (const dir of [userDataDir, projectDir]) rmSync(dir, { recursive: true, force: true })
})

/** Every `freeze` of the pane in the log: when its view came down (epoch ms). */
function detachTimes(paneId: string): number[] {
  const file = join(userDataDir, 'pane-debug.log')
  if (!existsSync(file)) return []
  const out: number[] = []
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^(\S+) freeze (\S+) detached in (\d+)ms, .* in (\d+)ms$/)
    if (!m || m[2] !== paneId) continue
    // Logged at the end; the view came down `detached` ms after a start `total` ms back.
    out.push(Date.parse(m[1]) - Number(m[4]) + Number(m[3]))
  }
  return out
}

test('opening the browser picker neither flashes the page nor shows a browsing pill', async () => {
  const shots = process.env.PICKER_SHOTS
  if (shots) mkdirSync(shots, { recursive: true })

  const picker = window.locator('.pane-source:visible').first()
  await window.waitForTimeout(2500)
  if (!(await picker.isVisible()))
    await window.click('.toolbar-btn[data-tab="browser"]:visible')
  await expect(picker).toBeVisible({ timeout: 15_000 })
  await expect(picker).toBeEnabled({ timeout: 10_000 })
  const paneId = (await window
    .locator('.browser-host[data-pane-id]:visible')
    .first()
    .getAttribute('data-pane-id'))!
  // Whichever of the two chats the window opened is A; the other one browses.
  const onScreen = paneId.split('::')[1]
  expect([chatA, chatB]).toContain(onScreen)
  if (onScreen !== chatA) [chatA, chatB] = [chatB, chatA]
  await window.evaluate(([id, url]) => window.cove.browserNavigate(id, url), [paneId, PAGE])
  await window.waitForTimeout(process.env.PICKER_URL ? 6000 : 1500)

  // The agent of ANOTHER chat of this project browses, for real: nothing here may say so.
  expect(await tool(chatB, 'browser_navigate', { url: PAGE })).toContain('Now at')
  await tool(chatB, 'browser_evaluate', { expression: 'document.title' })

  // A quiet run's window is hidden and draws no frames, so a capture of the page comes back
  // empty: stand in a picture for it. What is under test is the ORDER (still up, then page down).
  // With PICKER_URL the picture is the real page, taken by the agent's own screenshot tool
  // (which can draw a page the hidden window cannot); its "browsing" signal is let pass first.
  let realShot = ''
  if (process.env.PICKER_URL) {
    const out = await tool(chatA, 'browser_screenshot', {})
    realShot = out.split('\n').find((l) => /^[A-Za-z0-9+/=]{1000,}$/.test(l)) ?? ''
    await window.waitForTimeout(4500)
  }
  await app.evaluate(
    ({ webContents, nativeImage }, [origin, b64]) => {
      const pic = b64
        ? nativeImage.createFromBuffer(Buffer.from(b64, 'base64'))
        : nativeImage.createFromBitmap(Buffer.alloc(320 * 200 * 4, 0x9c), {
            width: 320,
            height: 200
          })
      for (const wc of webContents.getAllWebContents())
        if (wc.getURL().startsWith(origin))
          (wc as unknown as { capturePage: () => Promise<Electron.NativeImage> }).capturePage =
            async () => pic
    },
    [new URL(PAGE).origin, realShot] as const
  )

  // Note when the still is on screen (decoded), in the window's clock (same Mac as main's).
  await window.evaluate(() => {
    const w = window as unknown as { __stillAt?: number }
    w.__stillAt = undefined
    const seen = (): void => {
      const img = document.querySelector<HTMLImageElement>('.browser-frozen')
      if (img && img.complete && img.naturalWidth > 0 && !w.__stillAt) w.__stillAt = Date.now()
    }
    // A hidden window runs no animation frames: watch DOM changes, image loads and a fast timer.
    new MutationObserver(seen).observe(document.body, { subtree: true, childList: true })
    document.addEventListener('load', seen, true)
    const t = setInterval(() => {
      seen()
      if (w.__stillAt) clearInterval(t)
    }, 2)
  })
  const before = detachTimes(paneId).length
  await picker.click()
  await expect(window.locator('.pane-source-menu')).toBeVisible()
  await expect(window.locator('.browser-frozen')).toBeVisible({ timeout: 5000 })
  await expect.poll(() => detachTimes(paneId).length, { timeout: 5000 }).toBeGreaterThan(before)
  const stillAt = await window.evaluate(
    () => (window as unknown as { __stillAt?: number }).__stillAt ?? 0
  )
  const detachedAt = detachTimes(paneId)[before]
  // 1. No flash: the still was up before the page came down.
  expect(stillAt).toBeGreaterThan(0)
  expect(stillAt).toBeLessThanOrEqual(detachedAt)
  // 2. No pill: another chat's browsing is not this pane's.
  await expect(window.locator('.browsing-indicator')).toHaveCount(0)

  const theme = async (t: 'light' | 'dark'): Promise<void> => {
    await window.emulateMedia({ colorScheme: t })
    await window.evaluate((x) => document.documentElement.setAttribute('data-theme', x), t)
    await window.waitForTimeout(300)
  }
  for (const scheme of ['light', 'dark'] as const) {
    await theme(scheme)
    if (shots) await window.screenshot({ path: join(shots, `picker-open-${scheme}.png`) })
  }
  await theme('light')
  await window.keyboard.press('Escape')
  await picker.click() // closes it (toggle)
  await expect(window.locator('.pane-source-menu')).toHaveCount(0)
  await expect(window.locator('.browser-frozen')).toHaveCount(0, { timeout: 3000 })

  // This pane's own agent browsing: the pill is in the bar (HTML the page never covers),
  // and opening the picker does not change it.
  await tool(chatA, 'browser_evaluate', { expression: 'document.title' })
  const pill = window.locator('.browser-toolbar [data-testid="browsing-indicator"]')
  await expect(pill).toBeVisible()
  await picker.click()
  await expect(window.locator('.pane-source-menu')).toBeVisible()
  await expect(window.locator('.browsing-indicator')).toHaveCount(1)
  await expect(pill).toBeVisible()
  if (shots) await window.screenshot({ path: join(shots, 'own-agent-browsing-narrow.png') })
  await picker.click()
  if (shots) {
    // A wide pane shows the words too ("Browser first": the page fills the desk).
    await window.click('button[aria-label="Browser first"], button:has-text("Browser first")')
    await window.waitForTimeout(800)
    await tool(chatA, 'browser_evaluate', { expression: 'document.title' })
    for (const scheme of ['light', 'dark'] as const) {
      await theme(scheme)
      await window.screenshot({ path: join(shots, `own-agent-browsing-wide-${scheme}.png`) })
    }
  }
})
