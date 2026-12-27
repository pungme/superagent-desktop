import { test, expect, _electron as electron } from '@playwright/test'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * Real data: a chat saved with Claude's own "The user doesn't want to proceed with this tool use…" under
 * "Not sent #149" (2026-12-24) reads right too. COVE_PERF_DATA = copies of the stores (cloned per run),
 * CUT_PROJECT (default shotcaller), CUT_SHOTS=<dir>. Agents are stubs that exit at once, HOME is a temp folder.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.CUT_SHOTS
test.skip(!DATA, 'set COVE_PERF_DATA')

test('real data: a cut order says one plain line, never the raw text', async () => {
  test.setTimeout(120_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-cut-real-'))
  for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const bin = mkdtempSync(join(tmpdir(), 'cove-cut-bin-'))
  for (const name of ['claude', 'codex', 'agy']) {
    writeFileSync(join(bin, name), '#!/bin/sh\nexit 0\n')
    chmodSync(join(bin, name), 0o755)
  }
  const out = process.env.COVE_APP_OUT ?? 'out'
  const entry = join(__dirname, '..', out, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', entry],
    env: {
      ...process.env,
      HOME: mkdtempSync(join(tmpdir(), 'cove-cut-home-')),
      PATH: `${bin}:${process.env.PATH}`,
      COVE_E2E_CLAUDE_BIN: join(bin, 'claude'),
      COVE_E2E_AGY_BIN: '/usr/bin/false',
      COVE_E2E_QUIET: '1',
      COVE_NO_GIT_FETCH: '1',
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
    const row = page.getByTestId('sidebar-conductor-row').filter({ hasText: process.env.CUT_PROJECT ?? 'shotcaller' }).first()
    await row.locator('.sidebar-conductor-name').click({ timeout: 60_000 })
    const failed = page.locator('[data-testid="receipt-failed"]:visible').filter({ hasText: '#149' }).last()
    const list = page.locator('.easy-vrow:visible').first()
    await expect(list).toBeVisible({ timeout: 30_000 })
    await page.waitForTimeout(2500)
    await page.locator('.easy-vrow:visible').last().hover()
    for (let i = 0; i < 60 && !(await failed.count()); i++) {
      await page.mouse.wheel(0, -350)
      await page.waitForTimeout(120)
    }
    await expect(failed).toHaveCount(1)
    // Into the middle of the chat, for the picture.
    for (let i = 0; i < 40 && ((await failed.boundingBox())?.y ?? 0) > 600; i++) {
      await page.mouse.wheel(0, 60)
      await page.waitForTimeout(80)
    }
    await page.waitForTimeout(1500)
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
      await page.waitForTimeout(400)
      if (OUT) {
        mkdirSync(OUT, { recursive: true })
        await page.screenshot({ path: join(OUT, `real-${out}-${theme}.png`) })
      }
    }
    await expect(failed).toContainText('It was stopped before it ran.')
    await expect(page.getByText(/want to proceed with this tool use/)).toHaveCount(0)
  } finally {
    await app.close()
  }
})
