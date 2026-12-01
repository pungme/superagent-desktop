import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * Real data: the one quiet line in Settings → Advanced about the automatic cleanup of agents' copies of
 * the stores. COVE_PERF_DATA = a folder with copies of cove.db and transcripts.sqlite whose kv holds
 * storeCopies.last (the run it shows); STORECOPIES_SHOTS=<folder> keeps light and dark pictures.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.STORECOPIES_SHOTS
test.skip(!DATA, 'set COVE_PERF_DATA')

test('real data: Settings → Advanced says what the cleanup freed', async () => {
  test.setTimeout(180_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-storecopies-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  if (OUT) mkdirSync(OUT, { recursive: true })
  const app = await electron.launch({
    args: [join(process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out'), 'main', 'index.js')],
    env: { ...process.env, COVE_USER_DATA: data, NODE_ENV: 'production' }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    await page.evaluate(() =>
      window.dispatchEvent(
        new CustomEvent('cove:open-settings', { detail: { section: 'advanced' } })
      )
    )
    const line = page.getByTestId('storage-copies')
    await expect(line).toBeVisible({ timeout: 20_000 })
    console.log('LINE', (await line.innerText()).replace(/\s+/g, ' '))
    await expect(line).toContainText('12 unused data copies')
    await line.scrollIntoViewIfNeeded()
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
      if (OUT) await page.screenshot({ path: join(OUT, `settings-advanced-${theme}.png`) })
    }
  } finally {
    await app.close()
  }
})
