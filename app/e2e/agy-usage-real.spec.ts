import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync } from 'fs'

/**
 * Settings → Agents → the Antigravity login card on a COPY of real stores
 * (COVE_PERF_DATA), with the Mac's real `agy` answering `/usage` (read-only,
 * no model call). Checks each model group is named after the models agy lists
 * in it ("Claude Opus & Sonnet", not "Claude/GPT"). Opt-in: AGY_SHOTS=<folder>,
 * AGY_BIN=<path to agy>.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.AGY_SHOTS
const AGY = process.env.AGY_BIN
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
test.skip(!DATA || !OUT || !AGY, 'set COVE_PERF_DATA, AGY_SHOTS and AGY_BIN')

test('real data: Antigravity usage rows name their models, light and dark', async () => {
  test.setTimeout(180_000)
  const app = await electron.launch({
    args: [join(APP_OUT, 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: DATA!,
      COVE_PERF_DATA: DATA!,
      COVE_E2E_USAGE: '1',
      COVE_E2E_AGY_BIN: AGY!,
      NODE_ENV: 'production'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    mkdirSync(OUT!, { recursive: true })
    await page.click('.sidebar-settings[title="Settings"]')
    await page.click('.settings-nav-item:has-text("Agents")')
    const card = page.locator('.settings-account', { hasText: /^Your Antigravity login/ })
    await expect(card).toBeVisible({ timeout: 60_000 })
    await expect(card).toContainText('Gemini weekly', { timeout: 60_000 })
    await expect(card).toContainText('Claude Opus & Sonnet weekly')
    await expect(card).not.toContainText('Claude/GPT')
    await card.scrollIntoViewIfNeeded()
    for (const dark of [false, true]) {
      await page.evaluate(
        (x) => document.documentElement.setAttribute('data-theme', x ? 'dark' : 'light'),
        dark
      )
      await page.waitForTimeout(300)
      const name = dark ? 'dark' : 'light'
      await card.screenshot({ path: join(OUT!, `card-${name}.png`) })
      await page.screenshot({ path: join(OUT!, `settings-${name}.png`) })
    }
  } finally {
    await app.close()
  }
})
