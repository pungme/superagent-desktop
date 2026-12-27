import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'

/**
 * Settings › Statistics › Tokens processed on a COPY of the person's real stores (2026-12-21, "what is
 * going on here in statistic?" at 75.1B all time): the card says what the count is (mostly the
 * conversation re-read from cache) and, once turns record it, the new part's share and size.
 *
 * The copy's agents must never wake: a first run without stand-ins let its Conductors resume real agents
 * in the real folders for two minutes. Every agent CLI is a stand-in that exits at once.
 *
 * COVE_PERF_DATA = a CLONE of a data_copy folder, TOK_SHOTS = where the pictures go, TOK_LABEL names them.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.TOK_SHOTS
const LABEL = process.env.TOK_LABEL ?? 'after'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and TOK_SHOTS')

test('real data: tokens processed says what it counts', async () => {
  test.setTimeout(300_000)
  // HOME too: the CLIs are looked up in ~/.local/bin before PATH (codex has no stand-in variable).
  const home = mkdtempSync(join(tmpdir(), 'cove-tok-home-'))
  const fake = join(home, '.local', 'bin')
  mkdirSync(fake, { recursive: true })
  for (const bin of ['claude', 'codex', 'agy', 'gemini']) {
    writeFileSync(join(fake, bin), '#!/bin/sh\nexit 1\n')
    chmodSync(join(fake, bin), 0o755)
  }
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry],
    env: {
      ...process.env,
      HOME: home,
      PATH: `${fake}:${process.env.PATH}`,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: DATA!,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      COVE_E2E_AGY_BIN: join(fake, 'agy'),
      NODE_ENV: 'production'
    }
  })
  mkdirSync(OUT!, { recursive: true })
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
    for (const theme of ['Light', 'Dark']) {
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('cove:open-settings')))
      await page.waitForSelector('.settings-page', { timeout: 10_000 })
      await page.evaluate(
        (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
        theme === 'Dark'
      )
      await page.click('.settings-nav-item:has-text("Statistics")')
      await page.waitForSelector('.settings-stats-tiles', { timeout: 120_000 })
      await page.click('.mode-switch-btn:has-text("30 days")')
      const note = page.locator('.dash-tok-note')
      await expect(note).toBeVisible({ timeout: 60_000 })
      const text = (await note.textContent()) ?? ''
      expect(text).toMatch(/re-read from cache/)
      console.log(`${theme}: ${text}`)
      const head = page.locator('.settings-group-label', { hasText: /^.*Tokens processed/ }).first()
      await head.evaluate((el) => el.scrollIntoView({ block: 'center' }))
      await page.waitForTimeout(1200)
      await page.screenshot({ path: join(OUT!, `tokens-${LABEL}-${theme.toLowerCase()}.png`) })
    }
  } finally {
    await app.close()
  }
})
