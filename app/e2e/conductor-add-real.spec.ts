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
    const before = await section.locator('.sidebar-conductor-name').count()
    const shoot = async (name: string): Promise<void> => {
      await page.waitForTimeout(4000)
      await page.screenshot({ path: join(OUT!, `${name}.png`) })
    }
    for (const dark of [false, true]) {
      await page.evaluate((x) => {
        document.documentElement.setAttribute('data-theme', x ? 'dark' : 'light')
        window.cove.setTheme?.(x ? 'dark' : 'light')
      }, dark)
      await shoot(`add-${dark ? 'dark' : 'light'}`)
    }
    await page.evaluate(() => {
      document.documentElement.setAttribute('data-theme', 'light')
      window.cove.setTheme?.('light')
    })
    await add.click()
    const list = page.locator('.scs-choose')
    if (await list.count()) {
      await shoot('chooser')
      await list.locator('button').first().click()
    }
    await expect(page.getByTestId('start-conductor')).toBeVisible({ timeout: 10_000 })
    await page.screenshot({ path: join(OUT!, 'sheet.png') })
    await page.getByTestId('start-clean').click()
    await page.waitForTimeout(4000)
    const after = await section.locator('.sidebar-conductor-name').count()
    console.log('rows before/after', before, after)
    expect(after).toBe(before + 1)
    await shoot('after')
  } finally {
    await app.close()
  }
})
