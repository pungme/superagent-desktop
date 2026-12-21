import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Settings → Conductor → "Let the Conductor answer obvious questions for you" (2026-12-21: off by
 * default, a user found the Conductor deciding too fast without them knowing). On a COPY of the
 * person's real stores (COVE_PERF_DATA, cloned per run): an existing user who never turned it on
 * reads OFF; switched on it says what it covers and survives a reload; switched off again.
 * SELF_SHOTS=<folder> saves the row in light and dark, off and on.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.SELF_SHOTS
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const TITLE = 'Let the Conductor answer obvious questions for you'

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and SELF_SHOTS')

async function shoot(page: Page, name: string): Promise<void> {
  for (const dark of [false, true]) {
    await page.evaluate((d) => {
      document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light')
      window.cove.setTheme?.(d ? 'dark' : 'light')
    }, dark)
    await page.waitForTimeout(500)
    await page.screenshot({ path: join(OUT!, `${name}-${dark ? 'dark' : 'light'}.png`) })
  }
  await page.evaluate(() => {
    document.documentElement.setAttribute('data-theme', 'light')
    window.cove.setTheme?.('light')
  })
}

async function openSettings(page: Page): Promise<void> {
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent('cove:open-settings', { detail: { section: 'conductor' } }))
  )
  const row = page.locator('.settings-row', { hasText: TITLE })
  await expect(row).toBeVisible({ timeout: 20_000 })
  await row.scrollIntoViewIfNeeded()
  await page.evaluate(() => {
    const r = [...document.querySelectorAll('.settings-row')].find((e) =>
      e.textContent?.includes('Let the Conductor answer obvious')
    )
    r?.scrollIntoView({ block: 'center' })
  })
  await page.waitForTimeout(400)
}

test('real data: answering for the person is off by default and switches on and off', async () => {
  test.setTimeout(180_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-self-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  mkdirSync(OUT!, { recursive: true })
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry, '--use-mock-keychain', '--password-store=basic'],
    env: { ...process.env, COVE_USER_DATA: data, NODE_ENV: 'production' }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0]
      w.setSize(1440, 900)
      w.webContents.setZoomFactor(1)
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { state: 'attached', timeout: 60_000 })
    await page.waitForTimeout(1500)

    // An existing user: off unless they turned it on themselves.
    const stored = await page.evaluate(() => window.cove.conductorSelfAnswerGet())
    console.log('SELF default on the copy:', stored)
    expect(stored).toBe(false)
    await openSettings(page)
    const row = page.locator('.settings-row', { hasText: TITLE })
    const box = row.locator('input[type=checkbox]')
    await expect(box).not.toBeChecked()
    await expect(row).toContainText('every question an agent asks comes to you')
    await shoot(page, 'self-answer-off')

    // On: says what it covers, and holds across a reload.
    await row.locator('.switch').click()
    await expect(box).toBeChecked()
    await expect(row).toContainText('obvious, low-risk')
    await expect(row).toContainText('Never releases, deploys, merges')
    expect(await page.evaluate(() => window.cove.conductorSelfAnswerGet())).toBe(true)
    await shoot(page, 'self-answer-on')
    await page.reload()
    await page.waitForSelector('.sidebar', { state: 'attached', timeout: 60_000 })
    await openSettings(page)
    await expect(page.locator('.settings-row', { hasText: TITLE }).locator('input[type=checkbox]')).toBeChecked()

    // Off again.
    await page.locator('.settings-row', { hasText: TITLE }).locator('.switch').click()
    expect(await page.evaluate(() => window.cove.conductorSelfAnswerGet())).toBe(false)
  } finally {
    await app.close()
  }
})
