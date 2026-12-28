import { expect, test } from '@playwright/test'
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { inApp, openFromPage, rig, shoot } from './_user-apps'

/**
 * An app in a narrow window of a split has that window to itself, exactly on its box; Change shows
 * its chat there with the app as a mini, and Hide the chat gives the app the room back. Light and dark. APPS_SHOTS=<dir> saves pictures, with
 * APPS_PAGE=<html> for a page worth looking at.
 */
const SHOTS = process.env.APPS_SHOTS
const PAGE = process.env.APPS_PAGE

test('an app in a narrow split window', async () => {
  test.setTimeout(180_000)
  const r = rig()
  const own = join(r.pages, 'one.html')
  if (PAGE) copyFileSync(PAGE, own)
  else
    writeFileSync(
      own,
      '<!doctype html><title>One</title><h1>One</h1><button onclick="superagent.data.set(\'n\',1)">Add</button>'
    )
  const words = 'Make me a spending dashboard.'
  const { app, page } = await r.launch({
    FAKE_MAP: JSON.stringify([[words, 'one', 'Your dashboard is ready.']])
  })
  try {
    const { id } = (await page.evaluate((b) => window.cove.userApps.make(b), words))!
    await expect
      .poll(() => existsSync(join(r.data, 'apps', id, 'files', 'index.html')), { timeout: 30_000 })
      .toBe(true)
    const chat = await page.evaluate(async () => {
      const ws = (await window.cove.storeTree())
        .flatMap((g) => g.workspaces)
        .find((w) => w.path.endsWith('/proj'))!.id
      const id = await window.cove.chatCreate(ws)
      await window.cove.chatUpdate(id, { title: 'Fix the header' })
      return id
    })
    if (SHOTS) mkdirSync(SHOTS, { recursive: true })
    const pane = page.locator('[data-testid=app-pane]:visible')
    const viewAt = (): Promise<Electron.Rectangle | null> =>
      app.evaluate(({ BrowserWindow }, id) => {
        const v = BrowserWindow.getAllWindows()[0].contentView.children.find((c) =>
          (c as Electron.WebContentsView).webContents?.getURL().startsWith(`sa-app://${id}/`)
        )
        return v ? v.getBounds() : null
      }, id)
    /** How far the page is from its box, in pixels. */
    const off = async (): Promise<number> => {
      const [b, v] = [await pane.boundingBox(), await viewAt()]
      if (!b || !v) return 999
      return Math.max(
        ...(['x', 'y', 'width', 'height'] as const).map((k) => Math.abs(b[k] - v[k]))
      )
    }
    for (const t of ['light', 'dark'] as const) {
      await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), t)
      await page.evaluate((t) => localStorage.setItem('cove.theme', t), t)
      await page.reload()
      await page.waitForSelector('.sidebar')
      const tiles = page.locator('.workspace-view.in-tile:visible')
      if (!(await tiles.count())) {
        await openFromPage(page, id)
        await expect(pane).toBeVisible()
        await page
          .locator(`.sidebar [data-chat-id="${chat}"], .sidebar [data-root-chat-id="${chat}"]`)
          .first()
          .click({ modifiers: ['Meta'] })
      }
      await expect(tiles).toHaveCount(2)
      const mini = page.locator('.mini-pane:visible')
      const mine = page.locator('.workspace-view.in-tile', { has: pane })
      const change = mine.getByRole('button', { name: 'Change', exact: true })
      await expect(mini).toHaveCount(0)
      expect((await pane.boundingBox())!.width).toBeGreaterThan(
        (await mine.boundingBox())!.width - 30
      )
      await expect.poll(off, { timeout: 10_000 }).toBeLessThanOrEqual(1)
      const box = (await pane.boundingBox())!
      const tile = (await page.locator('.workspace-view.in-tile', { has: pane }).boundingBox())!
      console.log('SPLIT', t, JSON.stringify({ box, tile }))
      expect(box.x).toBeGreaterThanOrEqual(tile.x)
      // The whole window under its header, down to the edge.
      expect(box.y + box.height).toBeGreaterThan(tile.y + tile.height - 12)
      expect(box.x + box.width).toBeLessThanOrEqual(tile.x + tile.width + 1)
      expect(box.y + box.height).toBeLessThanOrEqual(tile.y + tile.height + 1)
      expect(await inApp(app, id, `matchMedia('(prefers-color-scheme: dark)').matches`)).toBe(
        t === 'dark'
      )
      // It lays itself out for the room it has: nothing wider than its own window.
      expect(await inApp(app, id, 'document.documentElement.scrollWidth - innerWidth')).toBe(0)
      await page.waitForTimeout(1000)
      if (SHOTS) await shoot(app, page, id, join(SHOTS, `4-split-${t}.png`))
      await change.click()
      await expect(mini).toHaveCount(1)
      await expect(mine.locator('textarea.easy-input')).toBeVisible()
      await page.waitForTimeout(600)
      await expect.poll(off, { timeout: 10_000 }).toBeLessThanOrEqual(1)
      if (SHOTS) await shoot(app, page, id, join(SHOTS, `4-split-change-${t}.png`))
      await mine.getByRole('button', { name: 'Hide the chat' }).click()
      await expect(mini).toHaveCount(0)
      // The window gets narrower: the page follows.
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1100, 760))
      await page.waitForTimeout(600)
      await expect.poll(off, { timeout: 10_000 }).toBeLessThanOrEqual(1)
      if (SHOTS) await shoot(app, page, id, join(SHOTS, `4-split-narrow-${t}.png`))
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
      await page.waitForTimeout(600)
    }
    // Still in use there: a press inside the page reaches it.
    if (!PAGE) {
      await inApp(app, id, 'document.querySelector("button").click()')
      expect(await inApp(app, id, 'superagent.data.get("n")')).toBe(1)
    }
  } finally {
    await app.close()
  }
})
