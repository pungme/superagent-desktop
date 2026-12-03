import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { copyFileSync, mkdirSync, writeFileSync } from 'fs'

/**
 * Settings › Statistics, the per-project cards (Tokens processed by project, Finished by project,
 * You were needed, Agent time) on a COPY of the person's real stores: each row shows the project's
 * own icon (the sidebar's), its bar in the icon's colour, every header and figure an icon.
 *
 * COVE_PERF_DATA = a CLONE of a data_copy folder (the app writes into it). CARDS_SHOTS = where the
 * pictures go, CARDS_LABEL names them (before / after), COVE_APP_OUT an older build inside app/.
 * CARDS_CHECK=0 skips the checks (for a before build). Launched through quiet-launch.cjs.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.CARDS_SHOTS
const LABEL = process.env.CARDS_LABEL ?? 'after'
const CHECK = process.env.CARDS_CHECK !== '0'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and CARDS_SHOTS')

test('real data: the per-project statistics cards carry icons', async () => {
  test.setTimeout(300_000)
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry],
    env: { ...process.env, COVE_E2E_QUIET: '1', COVE_USER_DATA: DATA!, NODE_ENV: 'production' }
  })
  mkdirSync(OUT!, { recursive: true })
  const facts: Record<string, unknown> = {}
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
    // Let the sidebar read the projects' icons once, as on the person's Mac.
    await page.waitForTimeout(4000)
    for (const theme of ['Light', 'Dark']) {
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('cove:open-settings')))
      await page.waitForSelector('.settings-page', { timeout: 10_000 })
      await page.click(`.mode-switch-btn:has-text("${theme}")`)
      await page.click('.settings-nav-item:has-text("Statistics")')
      await page.waitForSelector('.settings-stats-tiles', { timeout: 120_000 })
      const label = page.locator('.settings-group-label', { hasText: /Tokens processed by project/i })
      await expect(label).toBeVisible({ timeout: 60_000 })
      await label.evaluate((el) => el.scrollIntoView({ block: 'start' }))
      await page.waitForTimeout(1500)
      const t = theme.toLowerCase()
      await page.screenshot({ path: join(OUT!, `cards-${LABEL}-${t}.png`) })
      // The four cards alone, from the first label to the end of Agent time.
      const box = await page.evaluate(() => {
        const labels = [...document.querySelectorAll('.settings-group-label')]
        const first = labels.find((l) => /tokens processed by project/i.test(l.textContent ?? ''))
        const last = labels.find((l) => /agent time/i.test(l.textContent ?? ''))
        const card = last?.nextElementSibling
        if (!first || !card) return null
        const a = first.getBoundingClientRect()
        const b = card.getBoundingClientRect()
        return { x: a.left - 8, y: a.top - 8, width: b.right - a.left + 16, height: b.bottom - a.top + 16 }
      })
      if (box) {
        await label.evaluate((el) => el.scrollIntoView({ block: 'start' }))
        const fit = await page.evaluate((h) => h <= window.innerHeight, box.height)
        if (fit) await page.screenshot({ path: join(OUT!, `cards-crop-${LABEL}-${t}.png`), clip: box })
      }
      if (CHECK) {
        const rows = await page.evaluate(() =>
          [...document.querySelectorAll('.settings-stats-card .dash-row')].map((r) => ({
            name: r.querySelector('.dash-row-label')?.textContent ?? '',
            icon: r.querySelector('.stats-ptile img') ? 'picture' : r.querySelector('.stats-ptile') ? 'glyph' : 'none',
            bar: getComputedStyle(r.querySelector('.dash-row-bar')!).backgroundColor
          }))
        )
        facts[`rows-${t}`] = rows
        expect(rows.length).toBeGreaterThan(0)
        expect(rows.every((r) => r.icon !== 'none')).toBe(true)
        const headers = await page.evaluate(() =>
          [...document.querySelectorAll('.settings-stats .settings-group-label')].map((l) => ({
            text: l.textContent ?? '',
            icon: !!l.querySelector('.stats-head-icon')
          }))
        )
        facts[`headers-${t}`] = headers
        expect(headers.every((h) => h.icon)).toBe(true)
        // Every bar fits in its track (none spills or runs off the card).
        const spill = await page.evaluate(() =>
          [...document.querySelectorAll('.settings-stats-card .dash-row')].filter((r) => {
            const card = r.closest('.settings-stats-card')!.getBoundingClientRect()
            const n = r.querySelector('.dash-row-n')!.getBoundingClientRect()
            return n.right > card.right + 0.5
          }).length
        )
        expect(spill).toBe(0)
      }
      await page.click('.settings-done')
    }
    writeFileSync(join(OUT!, `facts-${LABEL}.json`), JSON.stringify(facts, null, 2))
  } finally {
    await app.close()
  }
})
