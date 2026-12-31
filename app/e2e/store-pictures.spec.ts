import { expect, test } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import DATA from './_catalog-data.cjs'
import { rig, shoot } from './_user-apps'

/**
 * Pictures of the Apps page, wide and narrow: for somebody new, an app's own page, and for somebody with
 * apps in use (made-up entries, a stand-in agent). STORE_SHOTS=<folder> npx playwright test e2e/store-pictures.spec.ts
 */
const SHOTS = process.env.STORE_SHOTS
test.skip(!SHOTS, 'set STORE_SHOTS')
const SAID: Record<string, string> = {
  'monday-report': 'Paying works again on every phone, and one in five more orders got through.',
  'follow-ups': 'Three messages are ready, and Hanna Lindqvist has waited the longest.',
  bills: 'Studio Kern is four days late, and hosting went up to 180 euros a year.'
}

for (const theme of ['light', 'dark'] as const)
  test(`the Apps page, ${theme}`, async () => {
    test.setTimeout(150_000)
    mkdirSync(SHOTS!, { recursive: true })
    const r = rig()
    writeFileSync(join(r.pages, 'one.html'), '<!doctype html><title>Stock</title><h1>Stock</h1>')
    const { app, page } = await r.launch({ FAKE_MS: '300', FAKE_MAP: JSON.stringify(Object.entries(SAID).map(([c, say]) => [`Do ${c}`, '', say])) })
    const store = page.getByTestId('apps-page')
    /** Wide and narrow; nothing pushed out at either. */
    const both = async (name: string, first?: () => Promise<void>): Promise<void> => {
      for (const [size, width] of [['wide', 1440], ['narrow', 800]] as const) {
        await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setSize(w, 900), width)
        await page.waitForTimeout(900)
        await first?.()
        expect(await store.locator('.appsp-scroll').evaluate((e) => e.scrollWidth - e.clientWidth), `${name} ${size}`).toBeLessThanOrEqual(0)
        await shoot(app, page, null, join(SHOTS!, `${name}-${size}-${theme}.png`))
      }
    }
    const dress = async (): Promise<void> =>
      void (await page.addStyleTag({ content: `.sidebar,body{background:${theme === 'dark' ? '#242426' : '#ededee'}!important}` }))
    const show = async (): Promise<void> => {
      await page.getByTestId('sidebar-apps').click()
      await expect(store).toBeVisible()
    }
    try {
      await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
      await page.evaluate((t) => localStorage.setItem('cove.theme', t), theme)
      await page.reload()
      await page.waitForSelector('.sidebar')
      await dress()
      await show()
      await both('1-new')
      await store.locator('[data-app="monday-report"] .appsp-open').click()
      await both('2-about')
      await store.getByRole('button', { name: '‹ Agents' }).click()
      await store.getByRole('button', { name: 'Get Monday report' }).click()
      await expect(store.getByRole('button', { name: 'Open Monday report' }).first()).toBeVisible()
      await both('3-got-one')
      for (const [c, say] of Object.entries(SAID)) {
        const { id } = (await page.evaluate((c) => window.cove.userApps.addOurs(c), c))!
        writeFileSync(join(r.data, 'apps', id, 'data.json'), JSON.stringify(Object.fromEntries(Object.entries((DATA as Record<string, object>)[c]).map(([k, v]) => [`d:${k}`, JSON.stringify(v)]))))
        await page.evaluate(([id, c]) => window.cove.userApps.start(id, { words: `Do ${c}` }), [id, c])
        await expect.poll(() => page.evaluate(async (id) => (await window.cove.userApps.list()).find((a) => a.id === id)?.agent?.last?.text, id), { timeout: 30_000 }).toContain(say.slice(0, 20))
        if (c === 'monday-report') await page.evaluate((id) => window.cove.userApps.ownTime(id, 'mon 08:00'), id)
      }
      await page.evaluate(() => window.cove.userApps.make('A list of what is in stock page:one'))
      await expect.poll(() => page.evaluate(async () => (await window.cove.userApps.list()).some((a) => a.working)), { timeout: 30_000 }).toBe(false)
      await show()
      await expect(store.locator('section').first()).toHaveAttribute('aria-label', 'Your agents')
      await both('4-in-use')
      // One that works by itself is as high as the others.
      expect(await store.locator('.appsp-mine').evaluateAll((all) => new Set(all.map((e) => Math.round(e.getBoundingClientRect().height))).size)).toBe(1)
      // Opened anew at each width: a window that changes its size closes it.
      await both('5-menu', async () => {
        await store.getByRole('button', { name: 'More for Monday report' }).click()
        await expect(page.getByText('Remove from Your agents')).toBeVisible()
      })
      // Brought back with the page open, the list a moment later: theirs still come first.
      const list = await page.evaluate(() => window.cove.userApps.list())
      await app.evaluate(({ ipcMain }, list) => {
        ipcMain.removeHandler('user-apps:list')
        ipcMain.handle('user-apps:list', () => new Promise((r) => setTimeout(r, 2000, list)))
      }, list)
      await page.reload()
      await page.waitForSelector('.sidebar')
      await dress()
      await expect(store.locator('.appsp-mine')).toHaveCount(list.length, { timeout: 15_000 })
      await expect(store.locator('section').first()).toHaveAttribute('aria-label', 'Your agents')
      await both('6-after-restart')
    } finally {
      await app.close()
    }
  })

/** Two rare states, brought about without a click: one they removed that worked by itself, and a list that cannot be read. */
for (const theme of ['light', 'dark'] as const)
  test(`removed, and not loaded, ${theme}`, async () => {
    test.setTimeout(120_000)
    mkdirSync(SHOTS!, { recursive: true })
    const r = rig()
    const { app, page } = await r.launch({ FAKE_MS: '300', FAKE_MAP: JSON.stringify(Object.entries(SAID).map(([c, say]) => [`Do ${c}`, '', say])) })
    const store = page.getByTestId('apps-page')
    const back = async (): Promise<void> => {
      await page.reload()
      await page.waitForSelector('.sidebar')
      await page.addStyleTag({ content: `.sidebar,body{background:${theme === 'dark' ? '#242426' : '#ededee'}!important}` })
      await expect(store).toBeVisible({ timeout: 30_000 })
    }
    const both = async (name: string): Promise<void> => {
      for (const [size, width] of [['wide', 1440], ['narrow', 800]] as const) {
        await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setSize(w, 900), width)
        await page.waitForTimeout(900)
        expect(await store.locator('.appsp-scroll').evaluate((e) => e.scrollWidth - e.clientWidth), `${name} ${size}`).toBeLessThanOrEqual(0)
        await shoot(app, page, null, join(SHOTS!, `${name}-${size}-${theme}.png`))
      }
    }
    try {
      await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
      const ids: Record<string, string> = {}
      for (const [c, say] of Object.entries(SAID)) {
        const { id } = (await page.evaluate((c) => window.cove.userApps.addOurs(c, false), c))!
        ids[c] = id
        writeFileSync(join(r.data, 'apps', id, 'data.json'), JSON.stringify(Object.fromEntries(Object.entries((DATA as Record<string, object>)[c]).map(([k, v]) => [`d:${k}`, JSON.stringify(v)]))))
        await page.evaluate(([id, c]) => window.cove.userApps.start(id, { words: `Do ${c}` }), [id, c])
        await expect.poll(() => page.evaluate(async (id) => (await window.cove.userApps.list()).find((a) => a.id === id)?.agent?.last?.text, id), { timeout: 30_000 }).toContain(say.slice(0, 20))
      }
      // The way it is kept once "Remove from Your agents" was chosen, with its own time switched off.
      await page.evaluate(async ([id, theme]) => {
        await window.cove.userApps.ownTime(id, 'mon 08:00')
        await window.cove.userApps.ownTime(id, null)
        const kept = JSON.parse(localStorage.getItem('cove.stripApps.v1') ?? '{}')
        localStorage.setItem('cove.stripApps.v1', JSON.stringify({ builtins: [], ...kept, removed: [id] }))
        localStorage.setItem('cove.theme', theme)
        localStorage.setItem('cove.overlay', 'apps')
      }, [ids['monday-report'], theme])
      await back()
      await expect(store.locator('.appsp-lead .appsp-kept')).toHaveText('What you had is kept. Working by itself stays off until you switch it on.')
      await store.locator('.appsp-lead').evaluate((e) => e.scrollIntoView({ block: 'center' }))
      await both('7-removed')
      await app.evaluate(({ ipcMain }) => {
        ipcMain.removeHandler('user-apps:list')
        ipcMain.handle('user-apps:list', () => Promise.reject(new Error('not now')))
      })
      await back()
      await expect(store.getByRole('alert')).toContainText('Your agents could not be loaded')
      await both('8-not-loaded')
    } finally {
      await app.close()
    }
  })
