import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SHOTS = process.env.COVE_SHOTS_DIR

/** First run, last step: offer the phone app, pair in place, or skip in one click. */
test('onboarding offers the phone app and pairs, or skips in one click', async () => {
  const data = mkdtempSync(join(tmpdir(), 'cove-onbp-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-onbp-proj-'))
  writeFileSync(join(proj, 'README.md'), '# x\n')
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: { ...process.env, COVE_USER_DATA: data, COVE_E2E_PROJECT: proj, NODE_ENV: 'production' }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await app.evaluate(({ ipcMain, BrowserWindow }) => {
      const ready = { installed: true, loggedIn: true, version: '1.0.0' }
      const none = { installed: false, loggedIn: false, version: null }
      ipcMain.removeHandler('env:detect')
      ipcMain.handle('env:detect', () => ({
        claude: ready,
        codex: none,
        antigravity: none,
        loggedIn: true,
        claudeInstalled: true,
        claudeVersion: null
      }))
      const st = {
        machineId: '',
        relay: { url: 'wss://x', state: 'offline', error: '', usage: null },
        devices: [] as unknown[],
        connected: [] as string[],
        pairing: { open: false } as Record<string, unknown>,
        keepAwake: false,
        keepAwakeAlways: true,
        directOn: true
      }
      const g = globalThis as unknown as { st: typeof st; push: () => void }
      g.st = st
      g.push = () =>
        BrowserWindow.getAllWindows().forEach((w) => w.webContents.send('companion:state', st))
      ipcMain.removeHandler('companion:state')
      ipcMain.handle('companion:state', () => st)
      ipcMain.removeHandler('companion:pair-start')
      ipcMain.handle('companion:pair-start', () => {
        st.pairing = {
          open: true,
          payload: { v: 1, name: 'Mac', relay: 'wss://x', m: 'ab'.repeat(16), k: 'secret1' },
          code: '482915',
          expiresAt: Date.now() + 120000
        }
        g.push()
        return {}
      })
      ipcMain.removeAllListeners('companion:pair-cancel')
      ipcMain.on('companion:pair-cancel', () => {
        st.pairing = { open: false }
        g.push()
      })
    })
    await page.evaluate(() => localStorage.removeItem('cove.onboarded'))
    await page.reload()

    await expect(page.getByTestId('onboarding-frame')).toBeVisible({ timeout: 15000 })
    await page.getByRole('button', { name: 'Continue', exact: true }).click()
    await page.getByTestId('onboarding-skip').click() // the Conductor
    await expect(page.getByTestId('onboarding-phone')).toBeVisible()
    await expect(page.getByTestId('onboarding-step')).toHaveText('Step 3 of 3 · Your phone')
    await expect(page.getByAltText(/QR code to download/)).toBeVisible()
    await expect(page.locator('.ob-phone-text a')).toHaveAttribute('href', /testflight\.apple\.com/)
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme })
      await page.waitForTimeout(600)
      await page.waitForTimeout(600)
      if (SHOTS) await page.screenshot({ path: join(SHOTS, `phone-step-offer-${scheme}.png`) })
    }

    // Pair in place.
    await page.getByTestId('onboarding-phone-pair').click()
    await expect(page.getByAltText('Pairing QR code')).toBeVisible()
    await expect(page.locator('.ob-phone-code')).toHaveText('482 915')
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme })
      await page.waitForTimeout(600)
      if (SHOTS) await page.screenshot({ path: join(SHOTS, `phone-step-pair-${scheme}.png`) })
    }
    // A phone asks: the code to compare is the thing to look at.
    await app.evaluate(({ ipcMain }) => {
      const g = globalThis as unknown as {
        st: { pairing: Record<string, unknown> }
        push: () => void
        decided: boolean[]
      }
      g.decided = []
      ipcMain.removeAllListeners('companion:pair-decide')
      ipcMain.on('companion:pair-decide', (_e, ok: boolean) => void g.decided.push(ok))
      g.st.pairing.request = { device: { id: 'd1', name: 'Pung’s iPhone', model: 'iPhone' } }
      g.push()
    })
    await expect(page.getByText('Is this the code on your phone?')).toBeVisible()
    expect(
      await page.locator('.ob-phone-code').evaluate((e) => parseFloat(getComputedStyle(e).fontSize))
    ).toBeGreaterThanOrEqual(30)
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme })
      await page.waitForTimeout(600)
      if (SHOTS) await page.screenshot({ path: join(SHOTS, `phone-step-ask-${scheme}.png`) })
    }
    await expect(page.getByTestId('onboarding-phone-accept')).toHaveText('The codes match')
    await page.getByTestId('onboarding-phone-accept').click()
    await expect
      .poll(() => app.evaluate(() => (globalThis as unknown as { decided: boolean[] }).decided))
      .toEqual([true])
    await app.evaluate(() => {
      const g = globalThis as unknown as {
        st: { devices: unknown[]; pairing: unknown }
        push: () => void
      }
      g.st.devices = [
        {
          id: 'd1',
          name: 'Pung’s iPhone',
          model: 'iPhone',
          pushToken: null,
          pushEnv: '',
          createdAt: 1,
          lastSeenAt: null
        }
      ]
      g.st.pairing = { open: false }
      g.push()
    })
    await expect(page.getByRole('status')).toContainText('Paired with Pung’s iPhone')
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme })
      await page.waitForTimeout(600)
      if (SHOTS) await page.screenshot({ path: join(SHOTS, `phone-step-paired-${scheme}.png`) })
    }
    await page.getByTestId('onboarding-phone-continue').click()
    await expect(page.locator('.sidebar')).toBeVisible()

    // Fresh run again, skip in one click.
    await app.evaluate(() => {
      const g = globalThis as unknown as { st: { devices: unknown[] }; push: () => void }
      g.st.devices = []
      g.push()
    })
    await page.evaluate(() => localStorage.removeItem('cove.onboarded'))
    await page.reload()
    await page.evaluate(() => localStorage.removeItem('cove.phoneOffered'))
    await page.reload()
    await page.getByRole('button', { name: 'Continue', exact: true }).click()
    // The Conductor was introduced above, so the phone is the second step.
    await expect(page.getByTestId('onboarding-step')).toHaveText('Step 2 of 2 · Your phone')
    await page.getByTestId('onboarding-skip').click() // one click
    await expect(page.locator('.sidebar')).toBeVisible()
    // Offered once: setting up again goes past it.
    expect(await page.evaluate(() => localStorage.getItem('cove.phoneOffered'))).toBe('1')
  } finally {
    await app.close()
    for (const d of [data, proj]) rmSync(d, { recursive: true, force: true })
  }
})
