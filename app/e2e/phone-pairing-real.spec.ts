import { test, expect, _electron as electron } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Settings → Phone while a phone asks to pair, on a clone of real stores (opt-in): the code is shown
 * large beside the question, and two phones on one code say so. Only the pairing itself is stood in.
 *   COVE_PERF_DATA=<dir>   PAIR_SHOTS=<dir>
 */
const DATA = process.env.COVE_PERF_DATA
const SHOTS = process.env.PAIR_SHOTS
test.skip(!DATA, 'set COVE_PERF_DATA')

test('the pairing question shows the code to compare', async () => {
  test.setTimeout(4 * 60_000)
  const work = mkdtempSync(join(tmpdir(), 'cove-pairreal-'))
  const data = join(work, 'data')
  mkdirSync(data)
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const app = await electron.launch({
    args: [
      join(__dirname, '..', 'out', 'main', 'index.js'),
      '--use-mock-keychain',
      '--password-store=basic'
    ],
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
    const real = await page.evaluate(() => window.cove.companionState())
    console.log(`PAIR real phones: ${real.devices.length}`)
    await page.evaluate(() =>
      window.dispatchEvent(new CustomEvent('cove:open-settings', { detail: { section: 'phone' } }))
    )
    const push = (pairing: unknown): Promise<void> =>
      app.evaluate(({ BrowserWindow }, st) => {
        for (const w of BrowserWindow.getAllWindows()) w.webContents.send('companion:state', st)
      }, { ...real, pairing } as never)
    const shoot = async (name: string): Promise<void> => {
      if (!SHOTS) return
      mkdirSync(SHOTS, { recursive: true })
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
        await page.waitForTimeout(400)
        await page.screenshot({ path: join(SHOTS, `${name}-${theme}.png`) })
      }
    }
    await expect(page.getByRole('button', { name: 'Show pairing code' })).toBeVisible()
    await push({
      open: true,
      payload: { v: 1, name: 'Mac', relay: 'wss://x', m: 'ab'.repeat(16), k: 'secret1' },
      code: '482915',
      expiresAt: Date.now() + 120_000,
      request: { device: { id: 'd-new', name: 'iPhone', model: 'iPhone17,1' } }
    })
    await expect(page.getByText('Is this the code on your phone?')).toBeVisible()
    await expect(page.locator('.phone-code')).toHaveText('482 915')
    await expect(page.getByRole('button', { name: 'The codes match' })).toBeVisible()
    await shoot('settings-ask')
    await push({ open: false, conflict: true })
    await expect(page.getByRole('alert')).toContainText('Two phones used that code')
    await shoot('settings-conflict')
  } finally {
    await app.close()
    rmSync(work, { recursive: true, force: true })
  }
})
