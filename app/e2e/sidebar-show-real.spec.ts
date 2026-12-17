import { test, expect, _electron as electron, Page } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, mkdirSync, copyFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'

/**
 * Real data: the "⇥" show-sidebar arrow in the top bar, next to the traffic lights, with the
 * project toolbar on the same row. In-page clicks (Playwright locator click, hidden window, no OS
 * mouse) on a clone of a data_copy (COVE_PERF_DATA, never written), light and dark, sidebar open
 * and collapsed. SSR_SHOTS=<dir> saves the top-left before and after each click.
 * It cannot prove the OS drag region: a Playwright click ignores drag regions. That is why the
 * hit test at the arrow's centre is checked too, and sidebar-show-button.spec.ts asserts that no
 * drag-region element overlaps the arrow.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.SSR_SHOTS
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const PROJECT = process.env.SSR_PROJECT ?? 'superagent'
test.skip(!DATA, 'set COVE_PERF_DATA')

test('real data: the show-sidebar arrow opens the sidebar, light and dark', async () => {
  test.setTimeout(240_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-ssr-'))
  const data = join(tmp, 'data')
  mkdirSync(data)
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', entry],
    env: { ...process.env, COVE_E2E_QUIET: '1', COVE_USER_DATA: data, NODE_ENV: 'production' }
  })
  try {
    const page: Page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 90_000 })
    await page
      .getByTestId('sidebar-conductor-row')
      .filter({ has: page.locator('.sidebar-conductor-name', { hasText: PROJECT }) })
      .first()
      .locator('.sidebar-conductor-name')
      .click()
    await page.waitForTimeout(1500)
    const gotIt = page.locator('[data-testid=whats-new] .wn-btn')
    if (await gotIt.count()) await gotIt.last().click()
    await page.waitForTimeout(400)
    if (OUT) mkdirSync(OUT, { recursive: true })
    const shot = async (name: string): Promise<void> => {
      if (!OUT) return
      await page.waitForTimeout(450)
      await page.screenshot({ path: join(OUT, `${name}.png`), clip: { x: 0, y: 0, width: 720, height: 90 } })
    }
    const collapsed = (): Promise<boolean> =>
      page.evaluate(() => !!document.querySelector('.app.sidebar-collapsed'))
    for (const dark of [false, true]) {
      const t = dark ? 'dark' : 'light'
      await page.evaluate((d) => {
        document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light')
        window.cove.setTheme?.(d ? 'dark' : 'light')
      }, dark)
      expect(await collapsed()).toBe(false)
      await shot(`1-open-${t}`)
      await page.locator('button[title^="Hide sidebar"]').first().click()
      await page.waitForSelector('.sidebar-show', { timeout: 5000 })
      await shot(`2-collapsed-${t}`)
      expect(await collapsed()).toBe(true)
      const b = (await page.locator('.sidebar-show').boundingBox())!
      const top = await page.evaluate(
        ([x, y]) => document.elementFromPoint(x, y)?.className ?? '',
        [b.x + b.width / 2, b.y + b.height / 2]
      )
      expect(String(top)).toContain('sidebar-show')
      await page.locator('.sidebar-show').click()
      await page.waitForTimeout(500)
      await shot(`3-after-arrow-${t}`)
      expect(await collapsed()).toBe(false)
    }
  } finally {
    await app.close()
    rmSync(tmp, { recursive: true, force: true })
  }
})
