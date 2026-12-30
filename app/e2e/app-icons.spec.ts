import { expect, test } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import DATA from './_catalog-data.cjs'
import { byHand, inApp, onAppsPage, openFromPage, rig, shoot } from './_user-apps'

/**
 * Our agents' own icons, wherever an app shows one: the Apps page, an open app, the bar beside a
 * project's chat, the sidebar's Splits and ⌘K. An app the person made keeps its plain tile.
 * ICON_SHOTS=<folder> keeps the pictures.
 */
const SHOTS = process.env.ICON_SHOTS
const OURS = ['monday-report', 'meetings', 'follow-ups', 'bills', 'bug-triage']
/** Not offered any more; who has one sees its icon as before. */
const HAD = ['weekly-report', 'research', 'release-notes']

for (const theme of ['light', 'dark'] as const)
  test(`the agents' icons everywhere, ${theme}`, async () => {
    test.setTimeout(150_000)
    if (SHOTS) mkdirSync(SHOTS, { recursive: true })
    const r = rig()
    writeFileSync(join(r.pages, 'one.html'), '<!doctype html><title>One</title><h1>One</h1>')
    const { app, page } = await r.launch({})
    const shot = async (n: string, id: string | null = null): Promise<void> => {
      if (!SHOTS) return
      await page.waitForTimeout(900)
      await shoot(app, page, id, join(SHOTS, `${n}-${theme}.png`))
    }
    try {
      await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
      const chat = await page.evaluate(async (t) => {
        localStorage.setItem('cove.theme', t)
        const ws = (await window.cove.storeTree()).flatMap((g) => g.workspaces).find((w) => w.path.endsWith('/proj'))!.id
        const id = await window.cove.chatCreate(ws)
        await window.cove.chatUpdate(id, { title: 'Fix the header' })
        return id
      }, theme)
      await page.reload()
      await page.waitForSelector('.sidebar')
      await page.addStyleTag({ content: `.sidebar,body{background:${theme === 'dark' ? '#242426' : '#ededee'}!important}` })
      const drawn = (l: ReturnType<typeof page.locator>): Promise<number> =>
        l.evaluateAll((all) => all.filter((i) => (i as HTMLImageElement).complete && (i as HTMLImageElement).naturalWidth > 0).length)

      await page.getByTestId('sidebar-apps').click()
      const onPage = page.getByTestId('apps-page')
      await expect(onPage.locator('[data-app] .appsp-open img.uapp-icon')).toHaveCount(OURS.length)
      await expect.poll(() => drawn(onPage.locator('img.uapp-icon'))).toBe(OURS.length)
      await shot('1-apps-page')
      await onPage.locator('[data-app="bills"] .appsp-open').click()
      await expect(onPage.locator('.appsp-head img.uapp-icon')).toBeVisible()
      await shot('2-about-bills')

      const made = (await page.evaluate(() => window.cove.userApps.make('A freezer list page:one')))!.id
      const ids: Record<string, string> = {}
      for (const c of [...HAD, ...OURS]) ids[c] = (await page.evaluate((c) => window.cove.userApps.addOurs(c), c))!.id
      const open = ids['release-notes']
      await page.evaluate((id) => window.cove.userApps.open(id), open)
      await byHand(page)
      await expect.poll(() => inApp(app, open, 'document.readyState'), { timeout: 20_000 }).toBe('complete')
      await inApp(app, open, `(()=>{for(const [k,v] of Object.entries(${JSON.stringify((DATA as Record<string, object>)['release-notes'])}))superagent.data.set(k,v)})()`)
      await page.waitForTimeout(900)
      await page.evaluate((id) => window.cove.userApps.reload(id), open)
      await page.waitForTimeout(300)
      await app.evaluate(({ app, BrowserWindow }) => void app.emit('browser-window-focus', {}, BrowserWindow.getAllWindows()[0]))
      await expect(page.locator('.workspace-view:visible img.uapp-icon:visible').first()).toBeVisible()
      await shot('3-open-app', open)
      await page.getByTestId('sidebar-apps').click()
      await expect(onPage.locator('.appsp-mine img.uapp-icon')).toHaveCount(OURS.length + HAD.length)
      await expect((await onAppsPage(page, made)).locator('.uapp-tile')).toBeVisible()
      await shot('4-apps-page-in-use')

      // The bar beside a project's chat, with an app open there.
      const row = page.locator(`.sidebar [data-chat-id="${chat}"], .sidebar [data-root-chat-id="${chat}"]`).first()
      await row.click()
      const bar = page.locator('[data-strip-app]:visible')
      await expect(bar.locator('img.uapp-icon')).toHaveCount(OURS.length + HAD.length)
      await expect(bar.locator('.uapp-tile')).toHaveCount(1)
      await page.locator(`[data-strip-app="${ids['follow-ups']}"]:visible`).click()
      await expect(page.locator('.strip-app-surface:visible')).toBeVisible()
      await shot('5-icon-strip', ids['follow-ups'])
      await page.locator(`[data-strip-app="${ids['follow-ups']}"]:visible`).click()

      // Beside a chat in a split: the sidebar's row has it.
      await openFromPage(page, ids['weekly-report'])
      await row.click({ modifiers: ['Meta'] })
      await expect(page.locator('.workspace-view.in-tile:visible')).toHaveCount(2)
      await expect(page.locator('.sidebar img.uapp-icon').first()).toBeVisible()
      await shot('6-sidebar', ids['weekly-report'])
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('menu:command-palette'))
      await page.locator('.cmdk-input').fill('Bills')
      await expect(page.locator('.cmdk-panel img.uapp-icon, [role="dialog"] img.uapp-icon').first()).toBeVisible()
      await shot('7-command-k')
    } finally {
      await app.close()
    }
  })
