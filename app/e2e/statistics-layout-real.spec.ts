import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'fs'

/**
 * Settings › Statistics uses the width of a wide window (2026-12-08, "we waste a lot of space left
 * and right"): up to ~1160px, its sections side by side; a narrow Settings keeps one column, and the
 * form pages (General, Keyboard…) keep their readable 620px.
 *
 * COVE_PERF_DATA = a CLONE of data_copy's folder (`cp -c`; the app writes into it). LAYOUT_SHOTS =
 * where the pictures and measurements go, LAYOUT_LABEL names them (before / after), COVE_APP_OUT
 * points at another build (inside app/). LAYOUT_CHECK=0 only records (for an old build).
 * Launched through quiet-launch.cjs so no native dialog can reach the screen.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.LAYOUT_SHOTS
const LABEL = process.env.LAYOUT_LABEL ?? 'after'
const CHECK = process.env.LAYOUT_CHECK !== '0'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const WIDTHS = (process.env.LAYOUT_WIDTHS ?? '800,1100,1440,1728').split(',').map(Number)

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and LAYOUT_SHOTS')

/** Plan usage as on the person's screenshot: the login and four more accounts (a test instance
 *  never reads the Keychain, so the copy would show one). Written only into the clone
 *  (LAYOUT_SEED=0 keeps what is there). No tokens: these accounts are never asked. */
function seedAccounts(dir: string): void {
  const file = join(dir, 'accounts.json')
  // The app writes its own accounts.json into the clone on the first run; ours replaces only that.
  if (existsSync(file) && process.env.LAYOUT_SEED === '0') return
  const h = 3_600_000
  const now = Date.now()
  const win = (label: string, percent: number, inH: number, model?: string): object => ({
    label,
    percent,
    resetsAt: now + inH * h,
    ...(model ? { model } : {})
  })
  const acct = (id: string, name: string): object => ({
    id,
    provider: 'claude',
    name,
    kind: 'token',
    addedAt: now
  })
  writeFileSync(
    file,
    JSON.stringify({
      accounts: [
        acct('acc-a', 'pung@example.com'),
        acct('acc-b', 'admin@'),
        acct('acc-c', 'wepush-team'),
        acct('acc-d', 'studio')
      ],
      usage: {
        'claude-login': {
          at: now,
          windows: [win('Weekly', 51, 90), win('Weekly Fable', 0, 90, 'fable')]
        },
        'acc-a': {
          at: now,
          windows: [
            win('5-hour', 0, 3),
            win('Weekly', 0, 130),
            win('Weekly Fable', 0, 130, 'fable')
          ]
        },
        'acc-b': {
          at: now,
          windows: [win('Weekly', 0, 150), win('Weekly Fable', 0, 150, 'fable')]
        },
        'acc-c': { at: now, windows: [win('5-hour', 0, 2), win('Weekly', 88, 40)] },
        'acc-d': { at: now, windows: [win('5-hour', 34, 4), win('Weekly', 12, 100)] }
      }
    })
  )
}

test('real data: Statistics fills a wide window, one column when narrow', async () => {
  test.setTimeout(600_000)
  seedAccounts(DATA!)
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
    await page.waitForSelector('.sidebar', { state: 'attached', timeout: 60_000 })
    for (const theme of ['Light', 'Dark']) {
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('cove:open-settings')))
      await page.waitForSelector('.settings-page', { timeout: 10_000 })
      await page.click('.settings-nav-item:has-text("General")')
      await page.click(`.mode-switch-btn:has-text("${theme}")`)
      for (const w of WIDTHS) {
        await app.evaluate(
          ({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setSize(width, 900),
          w
        )
        await page.waitForTimeout(300)
        // A form page keeps its readable column.
        await page.click('.settings-nav-item:has-text("General")')
        await page.waitForTimeout(200)
        const formW = await page
          .locator('.settings-section')
          .first()
          .evaluate((e) => e.getBoundingClientRect().width)
        await page.click('.settings-nav-item:has-text("Statistics")')
        await page.waitForSelector('.settings-stats-tiles', { timeout: 120_000 })
        await page.waitForSelector('.settings-stats-account', { timeout: 30_000 }).catch(() => {})
        await page.waitForTimeout(700)
        const m = await page.evaluate(() => {
          const content = document.querySelector('.settings-content') as HTMLElement
          const sec = document.querySelector('.settings-stats') as HTMLElement
          const head = document.querySelector('.settings-section-head') as HTMLElement
          const r = (e: Element | null): DOMRect | null => (e ? e.getBoundingClientRect() : null)
          const tiles = [...document.querySelectorAll('.settings-stats-tile')].map((e) => r(e)!)
          const tileCols = new Set(tiles.map((t) => Math.round(t.top))).size
          const labels = [
            ...document.querySelectorAll('.settings-stats .settings-group-label')
          ].map((e) => {
            const b = r(e)!
            return {
              text: (e.textContent ?? '').trim().slice(0, 40),
              left: Math.round(b.left),
              top: Math.round(b.top)
            }
          })
          const accounts = [...document.querySelectorAll('.settings-stats-account')].map((e) => {
            const b = r(e)!
            return { left: Math.round(b.left), top: Math.round(b.top), w: Math.round(b.width) }
          })
          const clipped = [...document.querySelectorAll('.settings-stats *')].filter((e) => {
            const el = e as HTMLElement
            return (
              el.scrollWidth > el.clientWidth + 1 &&
              getComputedStyle(el).overflowX === 'visible' &&
              el.clientWidth > 0
            )
          }).length
          return {
            content: Math.round(content.clientWidth),
            section: Math.round(sec.getBoundingClientRect().width),
            sectionLeft: Math.round(sec.getBoundingClientRect().left),
            headLeft: Math.round(head.getBoundingClientRect().left),
            hScroll: content.scrollWidth > content.clientWidth + 1,
            tileRows: tileCols,
            labels,
            accounts,
            clipped
          }
        })
        facts[`${theme}-${w}`] = { formW: Math.round(formW), ...m }
        const tag = `${LABEL}-${w}-${theme.toLowerCase()}`
        await page.screenshot({ path: join(OUT!, `statistics-${tag}.png`) })
        await page.locator('.settings-content').evaluate((e) => e.scrollTo(0, e.scrollHeight))
        await page.waitForTimeout(300)
        await page.screenshot({ path: join(OUT!, `statistics-${tag}-bottom.png`) })
        await page.locator('.settings-content').evaluate((e) => e.scrollTo(0, 0))
        if (CHECK) {
          expect(m.hScroll).toBe(false)
          expect(formW).toBeLessThanOrEqual(621)
          expect(m.headLeft).toBe(m.sectionLeft)
          if (m.content >= 760) {
            // Wide: past the old column, at most ~1160, sections side by side.
            expect(m.section).toBeGreaterThan(Math.min(800, m.content - 1))
            expect(m.section).toBeLessThanOrEqual(1161)
            const tops = m.labels.map((l) => l.top)
            expect(new Set(tops).size).toBeLessThan(tops.length)
            if (m.content >= 1000 && m.accounts.length > 1)
              expect(m.accounts[1].top).toBe(m.accounts[0].top)
          } else if (m.content < 700) {
            const lefts = new Set(m.labels.map((l) => l.left))
            expect(lefts.size).toBe(1)
          }
        }
      }
      // Agents stays a form page: a picture of it at the widest width to judge that by.
      await page.click('.settings-nav-item:has-text("Agents")')
      await page.waitForTimeout(800)
      await page.screenshot({
        path: join(OUT!, `agents-${LABEL}-${WIDTHS.at(-1)}-${theme.toLowerCase()}.png`)
      })
      await page.click('.settings-done')
    }
  } finally {
    writeFileSync(join(OUT!, `layout-${LABEL}.json`), JSON.stringify(facts, null, 2))
    await app.close()
  }
})
