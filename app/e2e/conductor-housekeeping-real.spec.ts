import { test, expect, _electron as electron } from '@playwright/test'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * Real data: the cleanup's housekeeping lines ("Freed the folder of 1 finished agent…", "… got a
 * fresh folder…") no longer show in a Conductor's chat (2026-12-22, "This message is so confusing
 * man"), on the Mac and in what the phone is sent. COVE_PERF_DATA = copies of the stores (cloned per
 * run); HK_PROJECT = the project whose Conductor to open (default superagent); HK_SHOTS=<folder>
 * keeps light and dark pictures. Agents are stubs that exit at once, HOME is a temp folder.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.HK_SHOTS
const PROJECT = process.env.HK_PROJECT ?? 'superagent'

test.skip(!DATA, 'set COVE_PERF_DATA')

test('real data: no cleanup lines in the Conductor chat', async () => {
  test.setTimeout(300_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-hk-real-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const bin = mkdtempSync(join(tmpdir(), 'cove-hk-bin-'))
  for (const name of ['claude', 'codex', 'agy']) {
    writeFileSync(join(bin, name), '#!/bin/sh\nexit 0\n')
    chmodSync(join(bin, name), 0o755)
  }
  const home = mkdtempSync(join(tmpdir(), 'cove-hk-home-'))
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
    await page
      .getByTestId('sidebar-conductor-row')
      .filter({ hasText: PROJECT })
      .first()
      .locator('.sidebar-conductor-name')
      .click()
    const chat = page.locator('.easy-chat[data-conductor-main]:visible')
    await expect(chat).toBeVisible({ timeout: 30_000 })
    await page.waitForTimeout(2500)
    // A cleanup line on its own row (the person quoting one inside their own message is theirs).
    const text = await chat.innerText()
    const rows = text.split('\n').map((l) => l.trim())
    const bad = rows.filter((l) => /^Freed the folders? of \d+ finished agents?\./.test(l))
    console.log('VISIBLE LINES', rows.length, 'CLEANUP LINES', bad.length)
    expect(bad).toEqual([])
    for (const dark of [false, true]) {
      await page.evaluate(
        (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
        dark
      )
      await page.waitForTimeout(400)
      if (OUT)
        await page.screenshot({ path: join(OUT, `conductor-${dark ? 'dark' : 'light'}.png`) })
    }
  } finally {
    await app.close()
  }
})
