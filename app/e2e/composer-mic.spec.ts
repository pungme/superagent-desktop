import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { createServer, Server } from 'http'
import type { AddressInfo } from 'net'

/**
 * Dictation in every message box: the floating chat (small box and whole chat),
 * the start screen, and the main composer, all with the same mic.
 * SHOT=<dir> saves pictures, light and dark.
 */

let app: ElectronApplication
let win: Page
let data: string
let proj: string
let site: Server | undefined

async function launch(withProject: boolean): Promise<void> {
  data = mkdtempSync(join(tmpdir(), 'cove-e2e-mic-'))
  proj = mkdtempSync(join(tmpdir(), 'cove-e2e-mic-proj-'))
  writeFileSync(join(proj, 'README.md'), '# e2e project\n')
  site = createServer((_q, r) => {
    r.writeHead(200, { 'Content-Type': 'text/html' })
    r.end('<title>Shop</title><body style="margin:0;background:#f4efe6"><h1>Candidates</h1></body>')
  })
  await new Promise<void>((r) => site!.listen(0, '127.0.0.1', () => r()))
  app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      ...(withProject ? { COVE_E2E_PROJECT: proj } : {}),
      NODE_ENV: 'production'
    }
  })
  win = await app.firstWindow()
  await win.waitForLoadState('domcontentloaded')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
  await win.evaluate(() => {
    localStorage.setItem('cove.onboarded', '1')
    localStorage.setItem('cove.connectionsOffered', '1')
  })
  if (process.env.MIC_DARK) await win.evaluate(() => localStorage.setItem('cove.theme', 'dark'))
  await win.reload()
  await win.waitForSelector('.sidebar', { timeout: 20_000 })
}

test.afterEach(async () => {
  await app?.close()
  site?.close()
  for (const d of [data, proj]) rmSync(d, { recursive: true, force: true })
})

async function shot(page: Page, name: string): Promise<void> {
  if (!process.env.SHOT) return
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.waitForTimeout(400)
    await page.screenshot({ path: join(process.env.SHOT, `${name}-${theme}.png`) })
  }
}

test('start screen has a mic that puts the words in the box', async () => {
  await launch(false)
  const screen = win.getByTestId('start-screen')
  await expect(screen).toBeVisible()
  const mic = screen.getByTestId('field-mic')
  await expect(mic).toBeVisible()
  await win.evaluate(() => document.querySelector('.intro')?.remove())
  await shot(win, 'start-screen')
})

test('the floating chat has a mic in its box and in the whole chat', async () => {
  await launch(true)
  await win.evaluate(async () => {
    const tree = await window.cove.storeTree()
    const ws = tree.flatMap((g) => g.workspaces).find((w) => w.name.includes('e2e'))!
    await window.cove.chatCreate(ws.id)
  })
  await win.click('.sidebar-item:has-text("e2e-project")')
  await win.waitForSelector('textarea.easy-input', { timeout: 20_000 })
  await expect(win.locator('.easy-mic:visible')).toHaveCount(1) // the main composer, as before
  await win.locator('.workspace-toolbar:visible .toolbar-btn:has-text("Browser")').click()
  const address = win.locator('.browser-address:visible')
  await address.fill(`http://127.0.0.1:${(site!.address() as AddressInfo).port}/`)
  await address.press('Enter')
  await win.locator('.desk-mode-switch:visible').getByRole('button', { name: 'Browser first' }).click()
  let fl: Page | undefined
  await expect
    .poll(() => (fl = app.windows().find((p) => p.url().endsWith('#float'))) !== undefined)
    .toBe(true)
  await fl!.waitForLoadState('domcontentloaded')
  await fl!.locator('.fl-mark').click()
  const box = fl!.locator('.fl-card .fl-box')
  await expect(box.getByTestId('field-mic')).toBeVisible()
  await fl!.locator('.fl-card input').fill('reject everyone that is not living in germany')
  await shot(fl!, 'float-box')
  await fl!.locator('.fl-card .fl-xp[title^="Show the whole chat"]').click()
  await expect(fl!.locator('.fl-dcomp').getByTestId('field-mic')).toBeVisible()
  await shot(fl!, 'float-full')
})
