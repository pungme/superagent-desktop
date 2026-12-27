import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Settings on a COPY of the person's real stores: the search, a landing, and the pages with their
 * icons, light and dark, wide and narrow. The agents' CLIs are stand-ins and HOME is empty.
 * SETSEARCH_SHOTS=<folder>, COVE_PERF_DATA=<copy>; for an older build COVE_APP_OUT + SETSEARCH_TAG=before.
 * heights-<tag>.json holds every row's height, to compare the two.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.SETSEARCH_SHOTS
const TAG = process.env.SETSEARCH_TAG ?? 'after'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
test.skip(!OUT || !DATA, 'set SETSEARCH_SHOTS and COVE_PERF_DATA')

const FAKE = `#!/bin/sh
case "$1" in
  --version) echo "2.1.325 (Claude Code)";;
  auth) echo '{"loggedIn":true,"email":"e2e@example.com","subscriptionType":"max"}';;
esac
exit 0
`

/** Not Superagent Control's own small window (#dot), which may open first. */
async function mainWindow(a: ElectronApplication): Promise<Page> {
  const main = (): Page | undefined =>
    a.windows().find((p) => p.url().includes('index.html') && !p.url().includes('#'))
  await expect.poll(() => !!main(), { timeout: 30_000 }).toBe(true)
  return main()!
}

test('Settings on real data', async () => {
  test.setTimeout(300_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-setsearch-real-'))
  const data = join(tmp, 'data')
  const home = join(tmp, 'home')
  mkdirSync(data)
  mkdirSync(join(home, '.claude'), { recursive: true })
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('/bin/cp', ['-c', join(DATA!, f), join(data, f)])
  writeFileSync(join(tmp, 'agent'), FAKE)
  chmodSync(join(tmp, 'agent'), 0o755)
  mkdirSync(OUT!, { recursive: true })
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(tmp, 'agent'),
      COVE_E2E_AGY_BIN: join(tmp, 'agent'),
      COVE_E2E_DOT: '1',
      HOME: home,
      NODE_ENV: 'production'
    }
  })
  try {
    const page = await mainWindow(app)
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { state: 'attached', timeout: 60_000 })
    await page.evaluate(() => window.cove.setComputerUse(true))
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('cove:open-settings')))
    await page.waitForSelector('.settings-page')
    const box = '.settings-search'
    // By its title: a narrow window shows the icons only.
    const nav = (id: string): Promise<void> =>
      page.click(`.settings-nav-item[title="${id[0].toUpperCase()}${id.slice(1)}"]`)
    for (const [size, width] of [
      ['wide', 1440],
      ['narrow', 760]
    ] as const)
      for (const t of ['light', 'dark']) {
        const shot = (name: string): Promise<unknown> =>
          page.screenshot({ path: join(OUT!, `${TAG}-${name}-${size}-${t}.png`) })
        await page.setViewportSize({ width, height: 900 })
        await page.evaluate((x) => {
          document.documentElement.setAttribute('data-theme', x)
          window.cove.setTheme?.(x as 'light')
        }, t)
        await nav('general')
        await page.waitForTimeout(250)
        if (await page.locator(box).isVisible()) {
          await page.fill(box, 'sleep')
          await page.waitForTimeout(200)
          await shot('search-sleep')
          if (TAG === 'after') {
            await page.fill(box, 'lid closed')
            await page.press(box, 'Enter')
            await page.waitForSelector('[data-setting="power.lid"][data-found]')
            await page.waitForTimeout(300)
            await shot('landing-lid-closed')
            await page.fill(box, 'terminals')
            await page.press(box, 'Enter')
            await page.waitForSelector('.setting-absent')
            await page.waitForTimeout(200)
            await shot('landing-not-there')
            await page.fill(box, 'zzzz')
            await page.waitForTimeout(100)
            await shot('search-nothing')
          }
          await page.fill(box, '')
        } else await shot('search-sleep')
        for (const id of [
          'general',
          'conductor',
          'advanced',
          'phone',
          'keyboard',
          'logins',
          'agents'
        ]) {
          await page.setViewportSize({ width, height: 2300 })
          await nav(id)
          await page.waitForTimeout(id === 'advanced' || id === 'conductor' ? 1500 : 700)
          await shot(`page-${id}`)
        }
      }
    await page.setViewportSize({ width: 1440, height: 900 })
    const heights: Record<string, number> = {}
    for (const id of ['general', 'conductor', 'advanced', 'keyboard', 'phone', 'about']) {
      await nav(id)
      await page.waitForTimeout(1200)
      const rows = await page.evaluate(() =>
        [...document.querySelectorAll('.settings-content .settings-row')].map(
          (r) =>
            [
              r.querySelector('strong')?.textContent ?? '',
              Math.round(r.getBoundingClientRect().height * 10) / 10
            ] as const
        )
      )
      for (const [k, h] of rows) heights[`${id}: ${k}`] = h
    }
    writeFileSync(join(OUT!, `heights-${TAG}.json`), JSON.stringify(heights, null, 1))
    expect(Object.keys(heights).length).toBeGreaterThan(20)
  } finally {
    await app.close()
    rmSync(tmp, { recursive: true, force: true })
  }
})
