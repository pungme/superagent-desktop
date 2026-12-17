import { test, expect, _electron as electron } from '@playwright/test'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * ↑ / ↓ walk through the messages the person sent before, on a CLONE of the real stores
 * (COVE_PERF_DATA, cloned again here). The agent is stood in for (agent:start answers at once), so
 * nothing real wakes. INPUT_SHOTS=<dir> saves light and dark pictures. Opens INPUT_PROJECT's (default
 * superagent) Conductor chat.
 */
const DATA = process.env.COVE_PERF_DATA
const SHOTS = process.env.INPUT_SHOTS
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
test.skip(!DATA, 'set COVE_PERF_DATA')

test('real data: up / down / esc through earlier messages', async () => {
  test.setTimeout(240_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-ih-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    if (existsSync(join(DATA!, f))) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), join(APP_OUT, 'main', 'quiet.cjs'))
  const app = await electron.launch({
    args: ['--force-device-scale-factor=2', join(APP_OUT, 'main', 'quiet.cjs')],
    env: { ...process.env, COVE_USER_DATA: data, NODE_ENV: 'production' }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow, ipcMain }) => {
      BrowserWindow.getAllWindows()[0].setSize(1440, 900)
      let n = 0
      ipcMain.removeHandler('agent:start')
      ipcMain.handle('agent:start', () => `fake-${++n}`)
      ipcMain.removeHandler('agent:suggestTitle')
      ipcMain.handle('agent:suggestTitle', () => null)
      ipcMain.removeAllListeners('agent:send')
      ipcMain.on('agent:send', () => {})
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    await page.waitForTimeout(3000)
    // The Conductor's own chat of a real project: it holds many of the person's messages.
    const PROJECT = process.env.INPUT_PROJECT ?? 'superagent'
    const row = page
      .getByTestId('sidebar-conductor-row')
      .filter({ hasText: PROJECT })
      .first()
      .locator('.sidebar-conductor-name')
    await row.scrollIntoViewIfNeeded()
    await row.click()
    await page.waitForTimeout(2500)
    const input = page.locator('textarea.easy-input:visible')
    await expect(input).toBeEnabled({ timeout: 30_000 })
    await input.click()
    const caret = (at: number): Promise<void> =>
      input.evaluate((el: HTMLTextAreaElement, a) => {
        const n = a < 0 ? el.value.length : a
        el.setSelectionRange(n, n)
      }, at)
    // In the Conductor's list an empty box's ↑ keeps selecting agents; ⌃P is history.
    await input.press('Control+p')
    const first = await input.inputValue()
    expect(first.length).toBeGreaterThan(0)
    await caret(0)
    await input.press('ArrowUp')
    const second = await input.inputValue()
    expect(second).not.toBe(first)
    await caret(-1)
    await input.press('ArrowDown')
    expect(await input.inputValue()).toBe(first)
    await caret(-1)
    await input.press('ArrowDown')
    expect(await input.inputValue()).toBe('') // back to the (empty) draft
    // A draft is restored by Esc, and ↑ mid-text edits the text, not history.
    await input.fill('my draft')
    await caret(0)
    await input.press('ArrowUp')
    expect(await input.inputValue()).toBe(first)
    await input.press('Escape')
    expect(await input.inputValue()).toBe('my draft')
    await input.fill('a\nb')
    await input.press('ArrowUp') // caret at end of line 2: moves up, no recall
    expect(await input.inputValue()).toBe('a\nb')
    // Sending records it: after a restart-free reload the new message is the newest.
    await input.fill('history probe message')
    await input.press('Enter')
    await page.waitForTimeout(500)
    await input.press('Control+p')
    expect(await input.inputValue()).toBe('history probe message')
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true })
      for (const t of ['light', 'dark']) {
        await page.evaluate((v) => document.documentElement.setAttribute('data-theme', v), t)
        await page.waitForTimeout(300)
        await page.screenshot({ path: join(SHOTS, `input-history-${t}.png`) })
      }
    }
  } finally {
    await app.close()
  }
})
