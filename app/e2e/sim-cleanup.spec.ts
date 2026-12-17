import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Settings → Agents → Simulators: the ones agents left behind, biggest first, cleared by
 * hand or by the switch. The main handlers are stood in for, so no real simulator is
 * ever touched; what the window asks them to delete is recorded.
 */
test('the simulator list shows size and why one is kept, and deletes what is picked', async () => {
  const data = mkdtempSync(join(tmpdir(), 'cove-sim-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-sim-proj-'))
  writeFileSync(join(proj, 'README.md'), '# e2e project\n')
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: { ...process.env, COVE_USER_DATA: data, COVE_E2E_PROJECT: proj, NODE_ENV: 'production' }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ ipcMain }) => {
      const day = 86_400_000
      const g = globalThis as unknown as { deleted: string[][]; auto: boolean[] }
      g.deleted = []
      g.auto = []
      let rows = [
        {
          udid: 'A',
          name: 'iPhone Duo',
          state: 'Booted',
          sizeBytes: 14e9,
          lastUsedAt: Date.now(),
          keep: 'running',
          removable: false
        },
        {
          udid: 'B',
          name: 'iPhone 17',
          state: 'Shutdown',
          sizeBytes: 9e9,
          lastUsedAt: Date.now() - 12 * day,
          keep: 'stock',
          removable: true
        },
        {
          udid: 'C',
          name: 'Fold Audit',
          state: 'Shutdown',
          sizeBytes: 3e9,
          lastUsedAt: Date.now() - 9 * day,
          keep: null,
          removable: true
        },
        {
          udid: 'D',
          name: 'SD Phone 69',
          state: 'Shutdown',
          sizeBytes: 2e9,
          lastUsedAt: Date.now() - 1 * day,
          keep: 'recent',
          removable: true
        },
        {
          udid: 'E',
          name: 'Phone Audit',
          state: 'Shutdown',
          sizeBytes: 1e9,
          lastUsedAt: Date.now() - 4 * day,
          keep: null,
          removable: true
        }
      ]
      let auto = true
      let hidden = false
      ipcMain.removeHandler('sim:crash-dialogs')
      ipcMain.handle('sim:crash-dialogs', () => hidden)
      ipcMain.removeHandler('sim:crash-dialogs-set')
      ipcMain.handle('sim:crash-dialogs-set', (_e, hide: boolean) => {
        hidden = hide
        return hidden
      })
      ipcMain.removeHandler('sim:cleanup-state')
      ipcMain.handle('sim:cleanup-state', () => ({
        rows,
        totalBytes: rows.reduce((n, r) => n + r.sizeBytes, 0),
        auto
      }))
      ipcMain.removeHandler('sim:cleanup-delete')
      ipcMain.handle('sim:cleanup-delete', (_e, udids: string[]) => {
        g.deleted.push(udids)
        const gone = rows.filter((r) => udids.includes(r.udid))
        rows = rows.filter((r) => !udids.includes(r.udid))
        return {
          deleted: gone.length,
          freedBytes: gone.reduce((n, r) => n + r.sizeBytes, 0),
          skipped: 0
        }
      })
      ipcMain.removeHandler('sim:cleanup-keep')
      ipcMain.handle('sim:cleanup-keep', (_e, udid: string, on: boolean) => {
        rows = rows.map((r) => (r.udid === udid ? { ...r, keep: on ? 'kept' : null } : r))
        return []
      })
      ipcMain.removeHandler('sim:cleanup-auto')
      ipcMain.handle('sim:cleanup-auto', (_e, on: boolean) => {
        g.auto.push(on)
        auto = on
        return on
      })
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 20_000 })
    await page.click('.sidebar-settings[title="Settings"]')
    await page.click('.settings-nav-item:has-text("Advanced")')

    const rows = page.locator('.settings-sim-row')
    await expect(rows).toHaveCount(5)
    await expect(rows.nth(0)).toContainText('iPhone Duo')
    await expect(rows.nth(0)).toContainText('14 GB')
    await expect(rows.nth(0)).toContainText('running')
    await expect(rows.nth(0).locator('input')).toBeDisabled()
    // Apple's own device is kept, and cannot be marked: it already is.
    await expect(rows.nth(1)).toContainText('iPhone 17')
    await expect(rows.nth(1)).toContainText('Apple’s own: kept')
    await expect(rows.nth(1).getByRole('button')).toHaveCount(0)
    await expect(rows.nth(2)).toContainText('Fold Audit')
    await expect(rows.nth(2)).toContainText('3.0 GB')
    await page.locator('.settings-sim-actions').scrollIntoViewIfNeeded()
    if (process.env.SHOT) await page.screenshot({ path: '/tmp/sa-sim.png' })

    // The explanation says what the switch does now.
    await expect(
      page.locator('.settings-row', { hasText: 'Clear out unused simulators' })
    ).toContainText('nobody has used for 3 days')

    // Marking one Keep takes it out of what the clean-up would delete.
    await expect(
      page.getByRole('button', { name: /Select the 2 the clean-up would delete/ })
    ).toBeVisible()
    await rows.nth(2).getByRole('button', { name: 'Keep' }).click()
    await expect(rows.nth(2)).toContainText('kept')
    await expect(rows.nth(2).getByRole('button', { name: 'Kept' })).toBeVisible()
    await expect(
      page.getByRole('button', { name: /Select the 1 the clean-up would delete/ })
    ).toBeVisible()
    // Letting it go puts it back.
    await rows.nth(2).getByRole('button', { name: 'Kept' }).click()
    await expect(
      page.getByRole('button', { name: /Select the 2 the clean-up would delete/ })
    ).toBeVisible()

    // The clean-up's picks: Fold Audit and Phone Audit, not Apple's own, the one used
    // yesterday or the running one.
    await page.getByRole('button', { name: /Select the 2 the clean-up would delete/ }).click()
    await expect(rows.nth(1).locator('input')).not.toBeChecked()
    await expect(rows.nth(2).locator('input')).toBeChecked()
    await expect(rows.nth(3).locator('input')).not.toBeChecked()
    await expect(rows.nth(4).locator('input')).toBeChecked()
    page.once('dialog', (d) => void d.accept())
    await page.getByRole('button', { name: /^Delete 2/ }).click()
    await expect(rows).toHaveCount(3)
    await expect(page.locator('.settings-sim-note')).toContainText('Deleted 2, freed 4.0 GB')
    expect(
      await app.evaluate(() => (globalThis as unknown as { deleted: string[][] }).deleted)
    ).toEqual([['C', 'E']])

    // The pop-ups switch: off to start with, and main says what it is after.
    const popups = page.locator('.settings-row', { hasText: 'quit unexpectedly' })
    await expect(popups.locator('input[type="checkbox"]')).not.toBeChecked()
    await popups.locator('.switch').click()
    await expect(popups.locator('input[type="checkbox"]')).toBeChecked()

    // The switch is remembered by main.
    await page
      .locator('.settings-row', { hasText: 'Clear out unused simulators' })
      .locator('.switch')
      .click()
    await expect
      .poll(() => app.evaluate(() => (globalThis as unknown as { auto: boolean[] }).auto))
      .toEqual([false])
  } finally {
    await app.close()
    for (const d of [data, proj]) rmSync(d, { recursive: true, force: true })
  }
})
