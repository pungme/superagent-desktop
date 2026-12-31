import { test, expect } from '@playwright/test'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { inApp, rig } from './_user-apps'

/** An app's life in the window, with a stand-in agent that writes the page a message names. */
const PAGE = (title: string): string =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title><h1>${title}</h1>`

test('from the sidebar: ask, watch it built, fold the chat, undo, rename, find, delete', async () => {
  test.setTimeout(180_000)
  const r = rig()
  writeFileSync(join(r.pages, 'one.html'), PAGE('One'))
  writeFileSync(join(r.pages, 'two.html'), PAGE('Two'))
  const trashed = join(r.tmp, 'trash')
  mkdirSync(trashed)
  const { app, page } = await r.launch({ FAKE_MS: '2500' })
  try {
    // The Trash is never the person's: a delete goes to a scratch folder, and is answered yes.
    await app.evaluate(({ shell, dialog }, to) => {
      const fs = process.getBuiltinModule('fs') as typeof import('fs')
      shell.trashItem = async (p: string) => fs.renameSync(p, `${to}/${p.split('/').pop()}`)
      dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as never
    }, trashed)
    const composer = page.locator('textarea.easy-input:visible')

    await page.getByTestId('sidebar-apps').click()
    await page.getByTestId('make-own').click()
    const sheet = page.getByTestId('new-app-sheet')
    const ask = sheet.locator('textarea')
    await expect(ask).toBeFocused()
    await expect(sheet.getByRole('button', { name: /Make it/ })).toBeDisabled()
    await ask.press('Escape')
    await expect(sheet).toBeHidden()
    await page.getByTestId('make-own').click()
    await sheet.getByRole('button', { name: 'Read my reviews' }).click()
    await expect(ask).toHaveValue(/customer reviews/i)
    await ask.fill('A freezer list page:one')
    await ask.press('Enter')
    await expect(sheet).toBeHidden()

    // Its page and its conversation, side by side; the sidebar's one Apps row is lit, and it is not under Chats.
    const pane = page.getByTestId('app-pane')
    const bar = page.getByTestId('app-bar')
    await expect(pane).toBeVisible()
    await expect(composer).toHaveAttribute('placeholder', 'Change this agent…', { timeout: 30_000 })
    const apps = page.getByTestId('sidebar-apps')
    await expect(apps).toHaveClass(/\bon\b/)
    await expect(page.locator('.sidebar-chat-row')).toHaveCount(0)
    const [a] = await page.evaluate(() => window.cove.userApps.list())
    const source = join(r.data, 'apps', a.id, 'files', 'index.html')
    // The chat says it is at work, though main started the turn; it stops when the turn ends.
    const thinking = page.locator('.easy-thinking:visible')
    await expect(thinking).toHaveCount(1)
    await expect.poll(() => existsSync(source), { timeout: 30_000 }).toBe(true)
    // The first page takes the outline's place by itself: this window is never the one in front.
    await expect.poll(() => inApp(app, a.id, 'document.title')).toBe('One')
    await expect(thinking).toHaveCount(0)

    await expect(bar).toContainText('Saved on this Mac', { timeout: 30_000 })

    // The native page sits exactly on its box, and steps aside for the window's own menus.
    const where = (): Promise<Electron.Rectangle | null> =>
      app.evaluate(({ BrowserWindow }, id) => {
        const w = BrowserWindow.getAllWindows()[0]
        const v = w.contentView.children.find((c) =>
          (c as Electron.WebContentsView).webContents?.getURL().startsWith(`sa-app://${id}/`)
        )
        return v ? v.getBounds() : null
      }, a.id)
    const fits = (): Promise<void> =>
      expect
        .poll(
          async () => {
            const b = await pane.boundingBox()
            const v = await where()
            if (!b || !v) return 999
            return Math.max(
              ...(['x', 'y', 'width', 'height'] as const).map((k) => Math.abs(b[k] - v[k]))
            )
          },
          { timeout: 10_000 }
        )
        .toBeLessThanOrEqual(1)
    await fits()
    await page.getByRole('button', { name: 'More for this agent' }).click()
    await expect.poll(where).toBeNull()
    await page.keyboard.press('Escape')
    await fits()

    // Hide folds the chat away; Change brings back the same mounted conversation, ready to type in.
    await composer.fill('draft stays')
    const wide = (await pane.boundingBox())!.width
    await bar.getByRole('button', { name: 'Hide the chat' }).click()
    await expect
      .poll(async () => (await pane.boundingBox())!.width)
      .toBeGreaterThan(wide + 200)
    await fits()
    await page.getByRole('button', { name: 'Change', exact: true }).click()
    await expect(composer).toHaveValue('draft stays')
    await expect(composer).toBeFocused()

    // One change, then Undo.
    await composer.fill('page:two')
    await composer.press('Enter')
    await expect(page.getByTestId('app-agent')).toHaveAttribute('data-state', 'now')
    const undo = page.getByRole('button', { name: 'Undo last change' })
    await expect(undo).toBeEnabled({ timeout: 30_000 })
    expect(readFileSync(source, 'utf8')).toContain('Two')
    await undo.click()
    await expect(bar).toContainText('Last change undone')
    expect(readFileSync(source, 'utf8')).toContain('One')
    await expect(undo).toBeDisabled()

    // Renamed on the Apps page, which the app's own bar leads back to; one click opens it again.
    await bar.getByRole('button', { name: '‹ Agents' }).click()
    const mine = page.locator('.appsp-mine')
    await expect(mine).toHaveCount(1)
    await mine.click({ button: 'right' })
    await page.getByText('Rename…').click()
    await page.getByLabel('Name', { exact: true }).fill('Freezer')
    await page.getByLabel('Name', { exact: true }).press('Enter')
    await expect(mine).toContainText('Freezer')
    await mine.locator('.appsp-tile').click()
    await expect(bar).toContainText('Freezer')
    await fits()

    // In the smallest window the chat goes under its app, both with room to use.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(800, 700))
    await expect
      .poll(async () => {
        const [a, c] = [(await pane.boundingBox())!, (await composer.boundingBox())!]
        return c.y >= a.y + a.height && c.width > 300 && a.height > 200
      })
      .toBe(true)
    await fits()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await fits()

    // Another place takes the page off screen; ⌘K brings the app back.
    await page.getByTestId('sidebar-routines').click()
    await expect.poll(where).toBeNull()
    // ⌘K itself is a native menu key, which a test cannot press: its message to the window is sent.
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].webContents.send('menu:command-palette')
    )
    const find = page.locator('.cmdk-input')
    await find.fill('freez')
    await expect(page.locator('.cmdk-section').first()).toContainText('Freezer')
    await find.press('Enter')
    await fits()

    // To the Trash, with its files, under its own name.
    await apps.click()
    await mine.click({ button: 'right' })
    await page.getByText('Move to Trash…').click()
    await expect(mine).toHaveCount(0)
    await expect(pane).toBeHidden()
    expect(readdirSync(trashed)).toEqual([`Freezer (Superagent agent ${a.id})`])
    expect(existsSync(join(r.data, 'apps', a.id))).toBe(false)
  } finally {
    await app.close()
  }
})
