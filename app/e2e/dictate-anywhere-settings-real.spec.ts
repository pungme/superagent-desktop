import { test, expect, _electron as electron } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Settings → General → "Dictate anywhere" (opt-in, real stores): shown on a beta, never on a stable.
 * The version is the only gate (shared/dot-gate.ts), so the same build is launched twice from an app
 * folder whose package.json says 2.1.32 or 2.1.33-beta.1 (app.getVersion() reads it, as a packaged
 * app reads its own). On the person's stores Superagent Control is off (dot.enabled = 0): the row must
 * still show on the beta (it was drawn only with Control on, so nobody with it off could find it).
 *
 *   COVE_PERF_DATA=<dir>      copies of cove.db + transcripts.sqlite (cloned)
 *   DICT_SHOTS=<dir>          pictures (beta light/dark, stable light)
 *   COVE_APP_OUT=<out dir>    another build; DICT_EXPECT_BETA_ROW=0 for one that hides it
 */
const DATA = process.env.COVE_PERF_DATA
const SHOTS = process.env.DICT_SHOTS
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const EXPECT_BETA_ROW = process.env.DICT_EXPECT_BETA_ROW !== '0'

test.skip(!DATA, 'set COVE_PERF_DATA')

/** An app folder for `version`, inside app/ so node_modules and native/ resolve as for out/. */
function appDir(version: string): string {
  const dir = join(__dirname, '..', `.e2e-v-${version}`)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir)
  for (const p of ['main', 'preload', 'renderer']) execFileSync('cp', ['-cR', join(APP_OUT, p), dir])
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name: 'superagent', version, main: 'main/index.js' })
  )
  return dir
}

for (const version of ['2.1.33-beta.1', '2.1.32']) {
  const beta = version.includes('-beta')
  test(`Dictate anywhere row on ${beta ? 'a beta' : 'a stable'} (${version})`, async () => {
    test.setTimeout(5 * 60_000)
    const work = mkdtempSync(join(tmpdir(), 'cove-dictset-'))
    const data = join(work, 'data')
    mkdirSync(data)
    for (const f of ['cove.db', 'transcripts.sqlite'])
      execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
    const dir = appDir(version)
    const app = await electron.launch({
      args: [dir, '--use-mock-keychain', '--password-store=basic'],
      env: {
        ...(process.env as Record<string, string>),
        COVE_USER_DATA: data,
        COVE_E2E_CLAUDE_BIN: '/usr/bin/false',
        COVE_NO_GIT_FETCH: '1',
        NODE_ENV: 'production'
      }
    })
    try {
      expect(await app.evaluate(({ app }) => app.getVersion())).toBe(version)
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await page.evaluate(() => {
        localStorage.setItem('cove.onboarded', '1')
        localStorage.setItem('cove.connectionsOffered', '1')
        localStorage.setItem('cove.whatsNewSeen', JSON.stringify(['*']))
      })
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
      await page.reload()
      await page.waitForSelector('.sidebar', { timeout: 90_000 })
      const controlOn = await page.evaluate(() => window.cove.dotEnabled?.())
      console.log(`DICTSET ${version} Superagent Control on: ${controlOn}`)
      await page.evaluate(() =>
        window.dispatchEvent(
          new CustomEvent('cove:open-settings', { detail: { section: 'general' } })
        )
      )
      const row = page
        .locator('.settings-row')
        .filter({ has: page.locator('strong', { hasText: /^Dictate anywhere$/ }) })
      const group = page.locator('#settings-dot-group')
      if (beta) {
        await expect(group).toHaveCount(1, { timeout: 20_000 })
        await group.scrollIntoViewIfNeeded()
        if (EXPECT_BETA_ROW) {
          await expect(row).toBeVisible({ timeout: 10_000 })
          await row.scrollIntoViewIfNeeded()
          await expect(row.locator('label.switch')).toHaveCount(1)
        } else await expect(row).toHaveCount(0)
      } else {
        await expect(page.locator('.settings-row').first()).toBeVisible({ timeout: 20_000 })
        await expect(group).toHaveCount(0)
        await expect(row).toHaveCount(0)
      }
      if (SHOTS) {
        mkdirSync(SHOTS, { recursive: true })
        const tag = beta ? 'beta' : 'stable'
        await page.waitForTimeout(400)
        await page.screenshot({ path: join(SHOTS, `settings-${tag}-light.png`) })
        if (beta) {
          await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
          await page.waitForTimeout(400)
          await page.screenshot({ path: join(SHOTS, `settings-${tag}-dark.png`) })
        }
      }
    } finally {
      await app.close()
      rmSync(dir, { recursive: true, force: true })
      rmSync(work, { recursive: true, force: true })
    }
  })
}
