import { test, expect, _electron as electron, Page } from '@playwright/test'
import { join } from 'path'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'

/**
 * Settings › Statistics › Tokens processed (2026-12-30, "what is going on here?"): a column with a date
 * under it stood higher than its neighbours, because only a label with words in it took a line, and the
 * date ran over the bars beside it. Every bar stands on one baseline, the dates have their own line, and
 * the range buttons show no focus ring after a mouse click.
 *
 * Runs on an empty profile (no use at all still has the Monday dates). COVE_PERF_DATA = a CLONE of a
 * data_copy folder and CHART_SHOTS = where the pictures go (CHART_LABEL names them) for real numbers;
 * CHART_CHECK=0 only records (an old build, COVE_APP_OUT, inside app/). Every agent CLI is a stand-in.
 */
const OUT = process.env.CHART_SHOTS
const LABEL = process.env.CHART_LABEL ?? 'after'
const CHECK = process.env.CHART_CHECK !== '0'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

/** Each chart's columns as drawn: where its bars stand and where the words of its dates are. */
function measure(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('.dash-spark')].map((chart) => {
      const cols = [...chart.querySelectorAll('.dash-spark-col')]
      const bars = cols.map((c) => c.querySelector('.dash-spark-bar')!.getBoundingClientRect())
      const words = cols.flatMap((c) => {
        const day = c.querySelector('.dash-spark-day')!
        if (!day.textContent || getComputedStyle(day).visibility === 'hidden') return []
        const range = document.createRange()
        range.selectNodeContents(day)
        return [range.getBoundingClientRect()]
      })
      const card = chart.closest('.settings-stats-card')!.getBoundingClientRect()
      const lowest = Math.max(...bars.map((b) => b.bottom))
      return {
        columns: cols.length,
        // One track height, so equal values draw equal bars.
        trackHeights: [
          ...new Set(cols.map((c) => c.querySelector('.dash-spark-track')!.clientHeight))
        ],
        dates: words.length,
        baselines: [...new Set(bars.map((b) => Math.round(b.bottom * 2) / 2))],
        heights: bars.map((b) => Math.round(b.height * 10) / 10),
        datesOnBars: words.filter((w) => w.top < lowest - 0.5).length,
        datesTouching: words.filter((w, i) => i > 0 && w.left < words[i - 1].right + 1).length,
        datesOutsideCard: words.filter((w) => w.left < card.left || w.right > card.right).length
      }
    })
  )
}

test('the token chart: one baseline, dates on their own line, no ring after a click', async () => {
  test.setTimeout(400_000)
  // HOME too: the CLIs are looked up in ~/.local/bin before PATH (codex has no stand-in variable).
  const home = mkdtempSync(join(tmpdir(), 'cove-chart-home-'))
  const fake = join(home, '.local', 'bin')
  mkdirSync(fake, { recursive: true })
  for (const bin of ['claude', 'codex', 'agy', 'gemini']) {
    writeFileSync(join(fake, bin), '#!/bin/sh\nexit 1\n')
    chmodSync(join(fake, bin), 0o755)
  }
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry],
    env: {
      ...process.env,
      HOME: home,
      PATH: `${fake}:${process.env.PATH}`,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: process.env.COVE_PERF_DATA ?? mkdtempSync(join(tmpdir(), 'cove-chart-data-')),
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      COVE_E2E_AGY_BIN: join(fake, 'agy'),
      NODE_ENV: 'production'
    }
  })
  if (OUT) mkdirSync(OUT, { recursive: true })
  const facts: Record<string, unknown> = {}
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { state: 'attached', timeout: 60_000 })
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('cove:open-settings')))
    await page.waitForSelector('.settings-page', { timeout: 10_000 })
    await page.click('.settings-nav-item:has-text("Statistics")')
    await page.waitForSelector('.settings-stats-tiles', { timeout: 120_000 })
    const block = page.locator('.stats-block', { has: page.locator('.dash-tok-row') })

    // 800 is narrow enough for the one-column page; 1440 has the sections side by side.
    for (const width of [1440, 800]) {
      await app.evaluate(
        ({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setSize(w, 900),
        width
      )
      for (const days of [7, 14, 30, 90]) {
        const button = page.locator('.mode-switch-btn', { hasText: `${days} days` })
        await button.click()
        await expect(block.locator('.dash-spark-col')).toHaveCount(days, { timeout: 60_000 })
        const ringPlain = await button.evaluate((b) => b.matches(':focus-visible'))
        await page.mouse.move(0, 0)
        // A key held after the click (⇧⌘4 for a screenshot) is what made Chromium draw the ring.
        await page.keyboard.press('Shift')
        const ring = await button.evaluate((b) => b.matches(':focus-visible'))
        const charts = await measure(page)
        facts[`${width}-${days}`] = { ringPlain, ring, charts }
        if (OUT)
          for (const theme of ['light', 'dark']) {
            await page.evaluate(
              (t) => document.documentElement.setAttribute('data-theme', t),
              theme
            )
            await page.waitForTimeout(500)
            await block.screenshot({
              path: join(OUT, `${LABEL}-${width}-${days}d-${theme}.png`)
            })
          }
        if (!CHECK) continue
        expect.soft(ring, `focus ring after a click on ${days} days`).toBe(false)
        for (const c of charts) {
          const at = `${c.columns} columns at ${width}`
          expect.soft(c.baselines, `one baseline, ${at}`).toHaveLength(1)
          expect.soft(c.trackHeights, `equal tracks, ${at}`).toHaveLength(1)
          expect.soft(c.datesOnBars, `dates below the bars, ${at}`).toBe(0)
          expect.soft(c.datesTouching, `dates apart, ${at}`).toBe(0)
          expect.soft(c.datesOutsideCard, `dates inside the card, ${at}`).toBe(0)
        }
        // Every date still shows, also when narrow.
        expect
          .soft(charts[0].dates)
          .toBeGreaterThanOrEqual(days <= 14 ? days : Math.floor(days / 7))
      }
    }

    // The keyboard keeps its ring.
    const seven = page.locator('.mode-switch-btn', { hasText: '7 days' })
    await seven.focus()
    await page.keyboard.press('Tab')
    const tabbed = page.locator('.mode-switch-btn', { hasText: '14 days' })
    await expect(tabbed).toBeFocused()
    expect(await tabbed.evaluate((b) => b.matches(':focus-visible'))).toBe(true)
  } finally {
    if (OUT) writeFileSync(join(OUT, `chart-${LABEL}.json`), JSON.stringify(facts, null, 2))
    await app.close()
  }
})
