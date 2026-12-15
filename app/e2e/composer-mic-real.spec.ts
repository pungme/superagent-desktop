import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, existsSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * The agent card's composer with its mic, on a COPY of the real stores
 * (COVE_PERF_DATA, cloned here). MIC_SHOTS=<folder>, MIC_PROJECT (default superagent).
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.MIC_SHOTS
const PROJECT = process.env.MIC_PROJECT ?? 'wepush'
const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
setInterval(() => {}, 1000)
`
test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and MIC_SHOTS')

test('real data: card composer has the mic, light and dark', async () => {
  test.setTimeout(240_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-mic-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const data = mkdtempSync(join(tmpdir(), 'cove-mic-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    if (existsSync(join(DATA!, f))) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: { ...process.env, COVE_USER_DATA: data, COVE_E2E_CLAUDE_BIN: join(fake, 'claude'), NODE_ENV: 'production' }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await page.reload()
    mkdirSync(OUT!, { recursive: true })
    // The real data opens on a Conductor already; else go in through the sidebar.
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    if (!(await panel.count().then((n) => n > 0 || false)))
      await panel.waitFor({ timeout: 30_000 }).catch(async () => {
        await page
          .getByTestId('sidebar-conductor-row')
          .filter({ hasText: PROJECT })
          .first()
          .locator('.sidebar-conductor-name')
          .click()
      })
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    // The full list, not the compact column beside a page: close the page like the cards spec does.
    const compact = page.getByTestId('conductor-compact')
    if (await compact.isVisible())
      await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    await expect(compact).toHaveCount(0, { timeout: 10_000 })
    await page.waitForTimeout(1500)
    const all = page.locator('[data-testid=conductor-session]')
    await expect(all.first()).toBeVisible({ timeout: 15_000 })
    let card = all.first()
    for (let i = 0; i < Math.min(8, await all.count()); i++) {
      const c = all.nth(i)
      const box = (await c.boundingBox())!
      await page.mouse.move(box.x + box.width / 2, box.y + 10)
      await page.mouse.move(box.x + box.width / 2 + 3, box.y + 14, { steps: 4 })
      await page.waitForTimeout(700)
      if ((await c.locator('button[aria-label="Show details"]').count()) > 0) {
        card = c
        break
      }
    }
    await card.locator('button[aria-label="Show details"]').click()
    await card.locator('button[aria-label="Peek"]').click()
    await expect(card.getByTestId('card-composer-input')).toBeVisible()
    await expect(card.getByTestId('card-composer').getByTestId('field-mic')).toBeVisible()
    await card.getByTestId('card-composer-input').fill('reject everyone that is not living in germany')
    for (const t of ['light', 'dark']) {
      await page.evaluate((x) => document.documentElement.setAttribute('data-theme', x), t)
      await page.waitForTimeout(400)
      await page.screenshot({ path: join(OUT!, `card-composer-real-${t}.png`) })
      await card.getByTestId('card-composer').screenshot({ path: join(OUT!, `card-composer-real-crop-${t}.png`) })
    }
  } finally {
    await app.close()
  }
})
