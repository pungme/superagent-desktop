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
      localStorage.setItem('cove.sidebarCollapsed', '0')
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
    const PROJECT = process.env.INPUT_PROJECT ?? 'wepush'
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
    const shoot = async (name: string): Promise<void> => {
      if (!SHOTS) return
      mkdirSync(SHOTS, { recursive: true })
      for (const t of ['light', 'dark']) {
        await page.evaluate((v) => document.documentElement.setAttribute('data-theme', v), t)
        await page.waitForTimeout(300)
        await page.screenshot({ path: join(SHOTS, `${name}-${t}.png`) })
      }
    }
    // Keys only, as a person presses them: no caret placed by the test. The Conductor's agent
    // list used to take plain ↑/↓ from an empty box, so ↑ there did nothing (2026-12-21).
    const noSelection = (): Promise<string | null> =>
      page
        .locator('.cr.kb-sel')
        .first()
        .getAttribute('data-chat', { timeout: 500 })
        .catch(() => null)
    await input.press('ArrowUp')
    const first = await input.inputValue()
    expect(first.length).toBeGreaterThan(0)
    expect(await noSelection()).toBeNull()
    await shoot('conductor-up-1')
    await input.press('ArrowUp')
    const second = await input.inputValue()
    expect(second).not.toBe(first)
    await shoot('conductor-up-2')
    // ↓ goes forward at once, even when the recalled message wraps over several lines.
    await input.press('ArrowDown')
    expect(await input.inputValue()).toBe(first)
    await input.press('ArrowDown')
    expect(await input.inputValue()).toBe('') // back to the (empty) draft
    // A draft is kept: ↑ goes to its start, ↑ again recalls, ↓ brings the draft back; so does Esc.
    await input.fill('my draft')
    await input.press('ArrowUp')
    expect(await input.inputValue()).toBe('my draft')
    await input.press('ArrowUp')
    expect(await input.inputValue()).toBe(first)
    await input.press('ArrowDown')
    expect(await input.inputValue()).toBe('my draft')
    await input.press('ArrowUp')
    await input.press('ArrowUp')
    expect(await input.inputValue()).toBe(first)
    await input.press('Escape')
    expect(await input.inputValue()).toBe('my draft')
    await shoot('conductor-draft-back')
    await input.fill('a\nb')
    await input.press('ArrowUp') // caret at end of line 2: moves up, no recall
    expect(await input.inputValue()).toBe('a\nb')
    // Sending records it: the new message is the newest.
    await input.fill('history probe message')
    await input.press('Enter')
    await page.waitForTimeout(500)
    await input.press('ArrowUp')
    expect(await input.inputValue()).toBe('history probe message')
    await input.press('ArrowDown')
    expect(await input.inputValue()).toBe('')

    // An agent opened in the Conductor: the same keys in its own box.
    const session = page.getByTestId('conductor-session').first()
    if (await session.count()) {
      await session.locator('.cr-open').click()
      const docked = page.locator('[data-testid="agent-docked-chat"] textarea.easy-input').first()
      await expect(docked).toBeVisible({ timeout: 20_000 })
      await docked.click()
      if (!(await docked.inputValue())) {
        await docked.press('ArrowUp')
        const a = await docked.inputValue()
        if (a) {
          await shoot('agent-up-1')
          await docked.press('ArrowUp')
          await docked.press('ArrowDown')
          expect(await docked.inputValue()).toBe(a)
          await docked.press('ArrowDown')
          expect(await docked.inputValue()).toBe('')
        }
      }
    }
  } finally {
    await app.close()
  }
})
