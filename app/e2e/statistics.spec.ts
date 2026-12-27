import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'

/**
 * Settings › Statistics: the Computer's old Dashboard, now in Settings. It is
 * reached from the Settings list, from the list's search, and from everything
 * that used to open the Dashboard; the Computer's dock no longer has it.
 *
 * COVE_STATS_DATA points at a COPY of a real data folder (never the live one)
 * to check it against real numbers; STATS_SHOTS saves screenshots there.
 */

let app: ElectronApplication
let window: Page
let userDataDir: string
const realData = process.env.COVE_STATS_DATA
const shotsDir = process.env.STATS_SHOTS

async function shot(name: string): Promise<void> {
  if (!shotsDir) return
  await window.waitForTimeout(400)
  await window.screenshot({ path: join(shotsDir, name) })
}

async function openSettings(section?: string): Promise<void> {
  await window.evaluate(
    (s) =>
      window.dispatchEvent(
        new CustomEvent('cove:open-settings', s ? { detail: { section: s } } : undefined)
      ),
    section
  )
  await window.waitForSelector('.settings-page', { timeout: 10_000 })
}

test.beforeAll(async () => {
  userDataDir = realData || mkdtempSync(join(tmpdir(), 'cove-e2e-stats-data-'))
  app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: { ...process.env, COVE_USER_DATA: userDataDir, NODE_ENV: 'production' }
  })
  window = await app.firstWindow()
  await window.waitForLoadState('domcontentloaded')
  await window.evaluate(() => localStorage.setItem('cove.onboarded', '1'))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1440, 900))
  await window.reload()
  await window.waitForSelector('.sidebar', { timeout: 60_000 })
})

test.afterAll(async () => {
  await app?.close()
  if (!realData) rmSync(userDataDir, { recursive: true, force: true })
})

test('Statistics is a section of Settings, in light and dark', async () => {
  test.setTimeout(240_000)
  for (const theme of ['Light', 'Dark']) {
    await openSettings()
    await window.click(`.mode-switch-btn:has-text("${theme}")`)
    await window.click('.settings-nav-item:has-text("Statistics")')
    await expect(window.locator('.settings-section-head h2')).toHaveText('Statistics')
    await window.waitForSelector('.settings-stats-tiles', { timeout: 120_000 })
    await expect(window.locator('.settings-stats-tile')).toHaveCount(6)
    await expect(
      window.locator('.settings-stats .settings-group-label', { hasText: 'Plan usage' })
    ).toBeVisible()
    await shot(`statistics-${theme.toLowerCase()}-top.png`)
    await window.locator('.settings-content').evaluate((el) => el.scrollTo(0, el.scrollHeight))
    await shot(`statistics-${theme.toLowerCase()}-bottom.png`)
    await window.click('.mode-switch-btn:has-text("90 days")')
    await expect(window.locator('.dash-spark-col')).toHaveCount(90, { timeout: 60_000 })
    await window.locator('.settings-content').evaluate((el) => el.scrollTo(0, 0))
    await shot(`statistics-${theme.toLowerCase()}-90d.png`)
    await window.click('.settings-done')
  }
})

test('searching Settings finds Statistics', async () => {
  await openSettings()
  await window.fill('.settings-search', 'tokens')
  // The settings themselves are listed now (settings-search.spec.ts); Statistics comes first.
  await expect(window.locator('.settings-result').first()).toContainText('Statistics')
  await shot('search-tokens.png')
  await window.press('.settings-search', 'Enter')
  await expect(window.locator('.settings-section-head h2')).toHaveText('Statistics')
  await window.fill('.settings-search', 'zzzz')
  await expect(window.locator('.settings-search-none')).toBeVisible()
  await window.fill('.settings-search', '')
  await expect(window.locator('.settings-nav-item')).toHaveCount(12)
  await window.click('.settings-done')
})

test('the old Dashboard ways in land on Statistics; the dock has no Dashboard', async () => {
  await window.evaluate(() => window.dispatchEvent(new CustomEvent('cove:open-dashboard')))
  await expect(window.locator('.settings-section-head h2')).toHaveText('Statistics')
  await window.click('.settings-done')
  // A Dashboard window remembered from before is not reopened as an empty frame.
  await window.evaluate(() =>
    localStorage.setItem(
      'cove.computerWindows',
      JSON.stringify([
        { id: 'dashboard-1', app: 'dashboard', rect: { x: 40, y: 40, w: 600, h: 400 }, z: 1 }
      ])
    )
  )
  await window.evaluate(() => window.dispatchEvent(new CustomEvent('cove:open-computer')))
  await window.waitForSelector('.dock', { timeout: 10_000 })
  await expect(window.locator('.dock-name', { hasText: 'Dashboard' })).toHaveCount(0)
  await expect(window.locator('.desktop-window, .dw', { hasText: 'Dashboard' })).toHaveCount(0)
  await shot('computer-dock.png')
})
