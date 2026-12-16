import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync } from 'fs'

/**
 * The "+" in the sidebar's Conductor header on a COPY of real stores (COVE_PERF_DATA, wepush's
 * Conductor present): it shows while a project has none, starting another Conductor adds a second
 * card. Opt-in: ADD_SHOTS=<folder>.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.ADD_SHOTS
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and ADD_SHOTS')

test('real data: + starts a second Conductor', async () => {
  test.setTimeout(240_000)
  const app = await electron.launch({
    args: [join(APP_OUT, 'main', 'index.js')],
    env: { ...process.env, COVE_USER_DATA: DATA!, COVE_PERF_DATA: DATA!, NODE_ENV: 'production' }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 1000))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    mkdirSync(OUT!, { recursive: true })
    const section = page.getByTestId('sidebar-conductor')
    await expect(section).toBeVisible({ timeout: 30_000 })
    const add = page.getByTestId('sidebar-conductor-add')
    await expect(add).toBeVisible()
    const names = section.locator('.sidebar-conductor-name')
    const before = await names.count()
    const shoot = async (name: string, dark: boolean): Promise<void> => {
      await page.waitForTimeout(dark ? 4000 : 1500)
      // The sidebar is translucent: light is its own element, dark is the window's left strip.
      if (dark) {
        // Capture aid only: the sidebar's native translucency does not render in a headless capture.
        await page.addStyleTag({ content: '.sidebar{background:#1c1d21 !important}' })
        await page.locator('.sidebar').screenshot({ path: join(OUT!, `${name}.png`) })
      } else await page.locator('.sidebar').screenshot({ path: join(OUT!, `${name}.png`) })
    }
    await shoot('1-light-plus', false)
    await add.click()
    await expect(page.locator('.scs-choose')).toBeVisible()
    await shoot('2-light-chooser', false)
    await page.evaluate(() => {
      document.documentElement.setAttribute('data-theme', 'light')
      window.cove.setTheme?.('light')
    })
    await page.waitForTimeout(1500)
    await page.evaluate(() => {
      document.documentElement.setAttribute('data-theme', 'dark')
      window.cove.setTheme?.('dark')
    })
    await shoot('4-dark-chooser', true)
    await add.click()
    await shoot('3-dark-plus', true)
    await page.evaluate(() => {
      document.documentElement.setAttribute('data-theme', 'light')
      window.cove.setTheme?.('light')
    })
    await page.waitForTimeout(2500)
    await add.click()
    await page.locator('.scs-choose button').first().click()
    await expect(page.getByTestId('start-conductor')).toBeVisible({ timeout: 10_000 })
    await page.getByTestId('start-clean').click()
    await page.waitForTimeout(4000)
    expect(await names.count()).toBe(before + 1)
    await shoot('5-light-second-card', false)
  } finally {
    await app.close()
  }
})
