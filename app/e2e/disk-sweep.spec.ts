import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Settings → Advanced: the automatic build-junk clean-up is on by default, can
 * be switched off (and stays off after a restart), shows what it last freed,
 * and has a Clean now button. A test run never deletes anything (the sweep is
 * inert under COVE_USER_DATA), so the "freed" note is seeded.
 */
test('Settings shows the auto clean row, a toggle that sticks, and Clean now', async () => {
  const data = mkdtempSync(join(tmpdir(), 'cove-disk-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-disk-proj-'))
  writeFileSync(join(proj, 'README.md'), '# x\n')
  const launch = (): ReturnType<typeof electron.launch> =>
    electron.launch({
      args: [join(__dirname, '..', 'out', 'main', 'index.js')],
      env: { ...process.env, COVE_USER_DATA: data, COVE_E2E_PROJECT: proj, NODE_ENV: 'production' }
    })
  const open = async (
    app: Awaited<ReturnType<typeof launch>>
  ): Promise<import('@playwright/test').Page> => {
    const w = await app.firstWindow()
    await w.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await w.reload()
    await w.waitForSelector('.sidebar', { timeout: 20_000 })
    await w.click('.sidebar-settings[title="Settings"]')
    await w.getByRole('button', { name: /^Advanced/ }).click()
    return w
  }

  let app = await launch()
  let w = await open(app)
  const row = w.getByText('Clean build junk automatically')
  await expect(row).toBeVisible()
  await expect(w.getByText('Nothing cleaned yet.')).toBeVisible()
  const toggle = w
    .locator('.settings-row', { hasText: 'Clean build junk automatically' })
    .locator('input[type=checkbox]')
  await expect(toggle).toBeChecked()
  await toggle.locator('xpath=..').click()
  await expect(toggle).not.toBeChecked()
  await w.getByRole('button', { name: 'Clean now' }).click()
  await expect(w.getByText(/Nothing to clean right now/)).toBeVisible()
  await app.close()

  // Off stays off after a restart.
  app = await launch()
  w = await open(app)
  const again = w
    .locator('.settings-row', { hasText: 'Clean build junk automatically' })
    .locator('input[type=checkbox]')
  await expect(again).not.toBeChecked()
  await app.close()
})
