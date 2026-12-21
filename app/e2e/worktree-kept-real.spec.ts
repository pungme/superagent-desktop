import { test, expect, _electron as electron } from '@playwright/test'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * Real data: Settings → Advanced lists the worktrees the automatic cleanup keeps because they hold
 * work ("kept: unsaved work"), from the records of the last runs (read-only; a test instance never
 * removes anything). COVE_PERF_DATA = copies of cove.db and transcripts.sqlite (cloned per run with
 * `cp -c`); WT_SHOTS=<folder> keeps light and dark pictures. The agents are stubs that exit at once,
 * with a temp HOME, so nothing runs in the real folders and nothing is left running.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.WT_SHOTS

test.skip(!DATA, 'set COVE_PERF_DATA')

test('real data: Settings → Advanced lists worktrees kept for unsaved work', async () => {
  test.setTimeout(300_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-wtkept-real-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const bin = mkdtempSync(join(tmpdir(), 'cove-wtkept-bin-'))
  for (const name of ['claude', 'codex', 'agy']) {
    writeFileSync(join(bin, name), '#!/bin/sh\nexit 0\n')
    chmodSync(join(bin, name), 0o755)
  }
  const home = mkdtempSync(join(tmpdir(), 'cove-wtkept-home-'))
  if (OUT) mkdirSync(OUT, { recursive: true })
  const entry = join(__dirname, '..', 'out', 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry],
    env: {
      ...process.env,
      HOME: home,
      PATH: `${bin}:${process.env.PATH}`,
      COVE_E2E_CLAUDE_BIN: join(bin, 'claude'),
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: data,
      NODE_ENV: 'production'
    }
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
    const kept = page.getByTestId('disk-kept')
    await expect(kept).toBeVisible({ timeout: 30_000 })
    await expect(kept.locator('.disk-kept-head')).toContainText(/worktrees? kept: unsaved work/)
    const rows = await kept.locator('.disk-kept-row').allInnerTexts()
    console.log('KEPT', rows.length, rows.slice(0, 5))
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.some((r) => r.startsWith('.'))).toBe(false)
    for (const r of rows) expect(r).toMatch(/uncommitted changes|commits not pushed/)
    for (const dark of [false, true]) {
      await page.evaluate(
        (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
        dark
      )
      await page.waitForTimeout(300)
      if (OUT)
        await page.screenshot({ path: join(OUT, `advanced-kept-${dark ? 'dark' : 'light'}.png`) })
    }
  } finally {
    await app.close()
  }
})
