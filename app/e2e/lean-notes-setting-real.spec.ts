import { test, expect, _electron as electron } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Settings → Conductor → Tokens → "Keep instruction files lean" on real stores (cloned):
 * the row is there, its switch turns the kv key on and off, light and dark pictures.
 *
 *   COVE_PERF_DATA=<dir>   copies of cove.db + transcripts.sqlite (cloned)
 *   LEAN_SHOTS=<dir>       pictures
 */
const DATA = process.env.COVE_PERF_DATA
const SHOTS = process.env.LEAN_SHOTS

test.skip(!DATA, 'set COVE_PERF_DATA')

test('Keep instruction files lean row', async () => {
  test.setTimeout(5 * 60_000)
  const work = mkdtempSync(join(tmpdir(), 'cove-lean-'))
  const data = join(work, 'data')
  mkdirSync(data)
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js'), '--use-mock-keychain', '--password-store=basic'],
    env: {
      ...(process.env as Record<string, string>),
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: '/usr/bin/false',
      COVE_NO_GIT_FETCH: '1',
      NODE_ENV: 'production'
    }
  })
  try {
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
    await page.evaluate(() =>
      window.dispatchEvent(new CustomEvent('cove:open-settings', { detail: { section: 'conductor' } }))
    )
    const row = page
      .locator('.settings-row')
      .filter({ has: page.locator('strong', { hasText: /^Keep instruction files lean$/ }) })
    await expect(row).toBeVisible({ timeout: 20_000 })
    await row.scrollIntoViewIfNeeded()
    const before = await page.evaluate(() => window.cove.conductorLeanNotesGet())
    await row.locator('label.switch').click()
    await expect
      .poll(() => page.evaluate(() => window.cove.conductorLeanNotesGet()))
      .toBe(!before)
    await row.locator('label.switch').click()
    await expect
      .poll(() => page.evaluate(() => window.cove.conductorLeanNotesGet()))
      .toBe(before)
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true })
      await page.waitForTimeout(400)
      await page.screenshot({ path: join(SHOTS, 'settings-lean-light.png') })
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
      await page.waitForTimeout(400)
      await page.screenshot({ path: join(SHOTS, 'settings-lean-dark.png') })
    }
  } finally {
    await app.close()
    rmSync(work, { recursive: true, force: true })
  }
})
