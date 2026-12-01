import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { copyFileSync, mkdirSync, writeFileSync } from 'fs'

/**
 * Settings › Statistics, "Finished today" on a COPY of the user's real stores (shared/finished-work.ts).
 * The tile read "2 · Tasks done today" on a day 30-odd agents shipped (it counted board cards only).
 *
 * COVE_PERF_DATA = a folder holding copies of cove.db and transcripts.sqlite (data_copy; clone it
 * with `cp -c` first, the app writes into it). STATS_SHOTS = where the pictures and numbers go.
 * STATS_LABEL names them (before / after); COVE_APP_OUT points at another build (inside app/).
 * Launched through quiet-launch.cjs so no native dialog can reach the screen.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.STATS_SHOTS
const LABEL = process.env.STATS_LABEL ?? 'after'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and STATS_SHOTS')

test('real data: Finished today counts the agents that finished', async () => {
  test.setTimeout(300_000)
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry],
    env: { ...process.env, COVE_E2E_QUIET: '1', COVE_USER_DATA: DATA!, NODE_ENV: 'production' }
  })
  mkdirSync(OUT!, { recursive: true })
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
    const facts: Record<string, unknown> = {}
    for (const theme of ['Light', 'Dark']) {
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('cove:open-settings')))
      await page.waitForSelector('.settings-page', { timeout: 10_000 })
      await page.click(`.mode-switch-btn:has-text("${theme}")`)
      await page.click('.settings-nav-item:has-text("Statistics")')
      await page.waitForSelector('.settings-stats-tiles', { timeout: 120_000 })
      const tile = page.locator('.settings-stats-tile').nth(2)
      await expect(tile).toBeVisible()
      await page.waitForTimeout(600)
      facts.tile = await tile.innerText()
      facts.tip = await tile.getAttribute('title')
      await page.screenshot({ path: join(OUT!, `statistics-${LABEL}-${theme.toLowerCase()}.png`) })
      await page.locator('.settings-stats-tiles').screenshot({
        path: join(OUT!, `tiles-${LABEL}-${theme.toLowerCase()}.png`)
      })
      await page.click('.settings-done')
    }
    facts.dashboard = await page.evaluate(async () => {
      const d = (await window.cove.eventsDashboard(14)) as Record<string, unknown>
      return { tasksToday: d.tasksToday, finished: d.finished, totals: d.totals }
    })
    writeFileSync(join(OUT!, `numbers-${LABEL}.json`), JSON.stringify(facts, null, 2))
    console.log(JSON.stringify(facts, null, 2))
  } finally {
    await app.close()
  }
})
