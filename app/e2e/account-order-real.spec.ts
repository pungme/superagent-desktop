import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync } from 'fs'
import { tmpdir } from 'os'

/**
 * Settings → Agents → "Account order" on a COPY of real stores (COVE_PERF_DATA, with an accounts.json
 * of three Claude accounts and their usage written beside it). Opt-in: ORDER_SHOTS=<folder>.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.ORDER_SHOTS
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const FAKE = `#!${process.execPath}
const a = process.argv.slice(2)
if (a[0] === '--version') { console.log('2.1.332 (Claude Code)'); process.exit(0) }
if (a[0] === 'auth' && a[1] === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'admin+claude@songpush.com', subscriptionType: 'team' })); process.exit(0) }
process.exit(0)
`
test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and ORDER_SHOTS')

test('real data: Account order row, light and dark, both choices', async () => {
  test.setTimeout(240_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-order-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const app = await electron.launch({
    args: [join(APP_OUT, 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: DATA!,
      COVE_PERF_DATA: DATA!,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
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
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 1500))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    mkdirSync(OUT!, { recursive: true })
    await page.click('.sidebar-settings[title="Settings"]')
    await page.click('.settings-nav-item:has-text("Agents")')
    await expect(page.locator('.settings-accounts')).toBeVisible()
    await page.waitForTimeout(3000)
    const row = page.locator('[data-testid="account-order"]')
    await row.scrollIntoViewIfNeeded()
    await expect(row.locator('.mode-switch-btn.active')).toHaveText('Smart')
    const rowBox = page.locator('.settings-row', { has: row })
    const shoot = async (name: string): Promise<void> => {
      await page.waitForTimeout(250)
      await page.locator('.settings-content').screenshot({ path: join(OUT!, `${name}.png`) })
      await rowBox.screenshot({ path: join(OUT!, `${name}-row.png`) })
    }
    for (const dark of [false, true]) {
      await page.evaluate(
        (x) => document.documentElement.setAttribute('data-theme', x ? 'dark' : 'light'),
        dark
      )
      await shoot(`smart-${dark ? 'dark' : 'light'}`)
    }
    await row.locator('.mode-switch-btn:has-text("Manual order")').click()
    await expect(row.locator('.mode-switch-btn.active')).toHaveText('Manual order')
    await shoot('manual-dark')
    // The row is not cut off: its words and buttons sit inside the content column.
    const box = await rowBox.boundingBox()
    const content = await page.locator('.settings-content').boundingBox()
    expect(box!.x + box!.width).toBeLessThanOrEqual(content!.x + content!.width + 1)
    const sw = await row.boundingBox()
    expect(sw!.x + sw!.width).toBeLessThanOrEqual(content!.x + content!.width)
  } finally {
    await app.close()
  }
})
