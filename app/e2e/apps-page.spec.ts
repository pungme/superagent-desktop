import { expect, test } from '@playwright/test'
import { rig } from './_user-apps'

/** The Apps page for somebody who has apps: brought back by a restart, searched, an app's menu, an app added back. */
type Run = Awaited<ReturnType<ReturnType<typeof rig>['launch']>>
const start = async (): Promise<Run & { bills: string }> => {
  const run = await rig().launch()
  const bills = (await run.page.evaluate(() => window.cove.userApps.addOurs('bills', false)))!.id
  await run.page.evaluate(() => window.cove.userApps.addOurs('follow-ups', false))
  await run.page.getByTestId('sidebar-apps').click()
  await expect(run.page.locator('.appsp-mine')).toHaveCount(2)
  return { ...run, bills }
}
const order = (page: Run['page']): Promise<(string | null)[]> =>
  page.getByTestId('apps-page').locator('section').evaluateAll((all) => all.map((s) => s.getAttribute('aria-label')))

test('brought back by a restart before the list is there, the person’s own apps still come first', async () => {
  test.setTimeout(90_000)
  const { app, page } = await start()
  try {
    const list = await page.evaluate(() => window.cove.userApps.list())
    await app.evaluate(({ ipcMain }, list) => {
      ipcMain.removeHandler('user-apps:list')
      ipcMain.handle('user-apps:list', () => new Promise((r) => setTimeout(r, 2500, list)))
    }, list)
    await page.reload()
    const store = page.getByTestId('apps-page')
    await expect(store).toBeVisible({ timeout: 30_000 })
    // It is not known yet: nothing says there are none, and nothing is there to be pushed down.
    expect(await order(page)).toEqual([])
    expect(await store.innerText()).not.toContain('None yet')
    await expect(store.locator('.appsp-mine')).toHaveCount(0, { timeout: 1 })
    await expect(store.locator('.appsp-mine')).toHaveCount(2, { timeout: 15_000 })
    expect((await order(page)).slice(0, 2)).toEqual(['Your agents', 'Agent store'])
  } finally {
    await app.close()
  }
})

test('a search that finds none of theirs has no empty heading', async () => {
  test.setTimeout(90_000)
  const { app, page } = await start()
  try {
    const store = page.getByTestId('apps-page')
    await store.getByRole('textbox').fill('monday')
    await expect(store.locator('[data-app="monday-report"]')).toBeVisible()
    expect(await order(page)).toEqual(['Agent store'])
    await store.getByRole('textbox').fill('bills')
    await expect(store.locator('.appsp-mine')).toHaveCount(1)
    expect((await order(page))[0]).toBe('Your agents')
  } finally {
    await app.close()
  }
})

test('the menu gives focus back, never takes it from what a pick opened; a schedule stays off, and that is said', async () => {
  test.setTimeout(90_000)
  const { app, page, bills } = await start()
  try {
    const store = page.getByTestId('apps-page')
    const more = store.getByRole('button', { name: 'More for Bills' })
    const menu = page.getByTestId('ctx-menu')
    await more.click()
    await expect(menu).toBeFocused()
    await page.evaluate(() => void window.dispatchEvent(new Event('resize')))
    await expect(menu).toHaveCount(0)
    await expect(more).toBeFocused()
    await more.click()
    await menu.getByRole('menuitem', { name: 'Rename…' }).click()
    await expect(store.locator('.appsp-mine input')).toBeFocused()
    await store.getByRole('textbox', { name: /^Search agents/ }).click()

    await page.evaluate((id) => window.cove.userApps.ownTime(id, 'mon 08:00'), bills)
    await more.click()
    await menu.getByRole('menuitem', { name: 'Remove from Your agents' }).click()
    await expect(store.locator('.appsp-mine')).toHaveCount(1)
    // Its tile is gone: on to the one beside it, not nowhere.
    await expect(store.locator('.appsp-mine .appsp-tile')).toBeFocused()
    const shop = store.locator('[data-app="bills"]')
    await expect(shop).toContainText('What you had is kept. Working by itself stays off until you switch it on.')
    await shop.getByRole('button', { name: 'Get Bills' }).click()
    await expect(store.locator('.appsp-mine')).toHaveCount(2)
    expect((await page.evaluate(() => window.cove.routinesList()))[0].enabled).toBe(0)
  } finally {
    await app.close()
  }
})

test('a list that could not be read says so, not that there is none; theirs come first once it can be', async () => {
  test.setTimeout(90_000)
  const { app, page } = await rig().launch()
  try {
    await page.evaluate(() => window.cove.userApps.addOurs('bills', false))
    const list = await page.evaluate(() => window.cove.userApps.list())
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('user-apps:list')
      ipcMain.handle('user-apps:list', () => Promise.reject(new Error('not now')))
    })
    await page.evaluate(() => localStorage.setItem('cove.overlay', 'apps'))
    await page.reload()
    const store = page.getByTestId('apps-page')
    await expect(store.getByRole('alert')).toContainText('Your agents could not be loaded', { timeout: 30_000 })
    await expect(store.getByRole('button', { name: 'Try again' })).toBeVisible()
    expect(await store.innerText()).not.toContain('None yet')
    expect(await order(page)).toEqual([])
    // Main tells the window when they change: that is as good as asking again.
    await app.evaluate(({ BrowserWindow }, list) => BrowserWindow.getAllWindows()[0].webContents.send('user-apps:changed', list), list)
    await expect(store.locator('.appsp-mine')).toHaveCount(1)
    await expect(store.getByRole('alert')).toHaveCount(0)
    expect((await order(page)).slice(0, 2)).toEqual(['Your agents', 'Agent store'])
  } finally {
    await app.close()
  }
})
