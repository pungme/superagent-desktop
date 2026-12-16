import { test, expect, _electron as electron } from '@playwright/test'
import { copyFileSync, mkdirSync, mkdtempSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * Real data: Settings → Advanced shows how much the projects' `.superagent/from-agents` rescue
 * copies hold (measured in the background, read-only; a test instance never deletes anything).
 * COVE_PERF_DATA = copies of cove.db and transcripts.sqlite (cloned per run with `cp -c`);
 * DISK_SHOTS=<folder> keeps light and dark pictures.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.DISK_SHOTS

test.skip(!DATA, 'set COVE_PERF_DATA')

test('real data: Settings → Advanced shows the rescue copies’ size', async () => {
  test.setTimeout(300_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-disk-real-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  if (OUT) mkdirSync(OUT, { recursive: true })
  const entry = join(__dirname, '..', 'out', 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry],
    env: { ...process.env, COVE_E2E_QUIET: '1', COVE_USER_DATA: data, NODE_ENV: 'production' }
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
    await page.click('.sidebar-settings[title="Settings"]')
    await page.getByRole('button', { name: /^Advanced/ }).click()
    const note = page.locator('.disk-clean-note')
    await expect(note).toContainText(/in files saved from agents \(\d+ folders?\)/, { timeout: 180_000 })
    console.log('NOTE', await note.innerText())
    for (const dark of [false, true]) {
      await page.evaluate(
        (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
        dark
      )
      await page.waitForTimeout(300)
      if (OUT) await page.screenshot({ path: join(OUT, `advanced-${dark ? 'dark' : 'light'}.png`) })
    }
  } finally {
    await app.close()
  }
})
