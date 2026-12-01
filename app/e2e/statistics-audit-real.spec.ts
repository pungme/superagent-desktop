import { test, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { copyFileSync, mkdirSync, writeFileSync } from 'fs'

/**
 * Settings › Statistics audit on a COPY of the real stores: every tile's text and the dashboard payload,
 * the whole page in light and dark. COVE_PERF_DATA (a clone, the app writes into it), STATS_SHOTS,
 * STATS_LABEL (before / after), COVE_APP_OUT for another build (inside app/), STATS_MOCK=1 adds the
 * proposed cards (mock-ups in the real classes) before the screenshot. quiet-launch.cjs: no dialogs.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.STATS_SHOTS
const LABEL = process.env.STATS_LABEL ?? 'after'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and STATS_SHOTS')

test('real data: Statistics page, light and dark', async () => {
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
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1100, 3500))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const facts: Record<string, unknown> = {}
    for (const theme of ['Light', 'Dark']) {
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('cove:open-settings')))
      await page.waitForSelector('.settings-page', { timeout: 10_000 })
      await page.click(`.mode-switch-btn:has-text("${theme}")`)
      await page.click('.settings-nav-item:has-text("Statistics")')
      await page.waitForSelector('.settings-stats-tiles', { timeout: 120_000 })
      await page.waitForTimeout(1500)
      if (process.env.STATS_MOCK) {
        await page.evaluate(MOCK)
        await page.locator('#sa-mock').screenshot({
          path: join(OUT!, `mock-${LABEL}-${theme.toLowerCase()}.png`)
        })
        await page.click('.settings-done')
        continue
      }
      facts[`tiles-${theme}`] = await page.locator('.settings-stats-tile').allInnerTexts()
      facts[`totals-${theme}`] = await page.locator('.settings-stats-totals').last().innerText()
      facts[`labels-${theme}`] = await page
        .locator('.settings-group-label, .settings-stats-card-title')
        .allInnerTexts()
      const el = page.locator('.settings-stats').first()
      await el.screenshot({ path: join(OUT!, `statistics-${LABEL}-${theme.toLowerCase()}.png`) })
      await page.click('.settings-done')
    }
    facts.dashboard14 = await page.evaluate(() => window.cove.eventsDashboard(14))
    writeFileSync(join(OUT!, `numbers-${LABEL}.json`), JSON.stringify(facts, null, 2))
  } finally {
    await app.close()
  }
})

/** Proposed cards, drawn with the page's own classes. Numbers are illustrative. */
const MOCK = `(() => {
  const bars = (rows, tone, fmt) => rows.map(([n, v, max]) => '<div class="dash-row"><span class="dash-row-name">' + n + '</span><div class="dash-row-track"><div class="dash-row-bar ' + tone + '" style="width:' + (v / max * 100) + '%"></div></div><span class="dash-row-n">' + fmt(v) + '</span></div>').join('')
  const totals = (rows) => '<div class="settings-stats-totals">' + rows.map(([n, l]) => '<div><b>' + n + '</b><span>' + l + '</span></div>').join('') + '</div>'
  const spark = (vals, labels) => { const m = Math.max(...vals); return '<div class="dash-spark">' + vals.map((v, i) => '<div class="dash-spark-col"><span class="dash-spark-val">' + v + '</span><div class="dash-spark-track"><div class="dash-spark-bar" style="height:' + Math.max(3, v / m * 100) + '%"></div></div><span class="dash-spark-day">' + labels[i] + '</span></div>').join('') + '</div>' }
  const card = (t, body) => '<div class="settings-group-label">' + t + '</div><div class="settings-stats-card">' + body + '</div>'
  const root = document.querySelector('.settings-stats')
  const el = document.createElement('section'); el.id = 'sa-mock'; el.className = 'settings-section settings-stats'
  el.style.cssText = 'padding:0 0 12px'
  el.innerHTML =
    card('1 · Agent time · 7 days', totals([['41 h', 'agent-hours worked'], ['38 min', 'average to Done'], ['22 min', 'median to Done'], ['6 h 10 min', 'longest']]) + '<div style="height:10px"></div>' + bars([['supercut', 14.5, 14.5], ['superagent', 9.2, 14.5], ['wepush', 6.1, 14.5], ['mff-landingpage', 2.4, 14.5]], 'dash-bar-site', (n) => n + ' h')) +
    card('2 · You were needed · 7 days', totals([['63', 'times an agent asked you'], ['11 min', 'average wait for you'], ['2 h 10 min', 'longest wait'], ['74%', 'answered in 15 min']]) + '<div style="height:10px"></div>' + bars([['wepush', 24, 24], ['supercut', 19, 24], ['superagent', 15, 24], ['superdraft', 5, 24]], '', (n) => n + '×')) +
    card('3 · Per finished agent · 7 days', totals([['196 M', 'tokens per finished agent'], ['2.3', 'turns to Done (median)'], ['55', 'finished']]) + '<div style="height:10px"></div>' + spark([3, 7, 10, 4, 9, 12, 10], ['M', 'T', 'W', 'T', 'F', 'S', 'S'])) +
    card('4 · This week, in one line', '<div style="padding:6px 4px;line-height:1.55;color:var(--text)">55 agents finished, up 18% on last week. Supercut led with 25. You were asked 63 times and answered most within 15 minutes. Busiest day: Tuesday.</div>')
  root.parentElement.appendChild(el)
  return true
})()`
