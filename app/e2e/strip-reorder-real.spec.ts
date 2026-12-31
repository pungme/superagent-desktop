import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { rig, inApp } from './_user-apps'

/**
 * The project strip in the person's own order, on a copy of real data (COVE_PERF_DATA from
 * data_copy) with stand-in agents and an empty home. Input goes only into that hidden test window.
 * STRIP_SHOTS = a folder kept out of git.
 */
const DATA = process.env.COVE_PERF_DATA
const SHOTS = process.env.STRIP_SHOTS
const KEY = 'cove.stripApps.v1'
const TOOLS = ['files', 'board', 'term', 'browser', 'contacts', 'builds']

const bar = (page: Page): Locator => page.locator('.desk-tabs:visible').first()
const slot = (page: Page, id: string): Locator => bar(page).locator(`[data-strip-slot="${id}"]`)
const order = (page: Page): Promise<string[]> =>
  bar(page)
    .locator('[data-strip-slot]')
    .evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.stripSlot!))
const saved = (page: Page): Promise<{ order?: string[] }> =>
  page.evaluate((k) => JSON.parse(localStorage.getItem(k)!), KEY)
const centre = async (l: Locator): Promise<{ x: number; y: number }> => {
  const b = (await l.boundingBox())!
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
}
/** Press on `id`, carry it to the middle of `over`; the button stays down. */
async function carry(page: Page, id: string, over: string): Promise<void> {
  const from = await centre(slot(page, id))
  const to = await centre(slot(page, over))
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 12 })
}
async function drag(page: Page, id: string, over: string): Promise<void> {
  await carry(page, id, over)
  await page.mouse.up()
  await expect(page.locator('.strip-ghost')).toHaveCount(0)
  await page.waitForTimeout(250)
}
const theme = async (app: ElectronApplication, page: Page, t: string): Promise<void> => {
  await app.evaluate(
    ({ BrowserWindow }, theme) =>
      BrowserWindow.getAllWindows()[0].webContents.send('app:set-theme', { theme }),
    t
  )
  await expect(page.locator('html')).toHaveAttribute('data-theme', t)
  await page.waitForTimeout(900)
}
/** The whole window, and the strip with its surroundings close up. */
async function picture(page: Page, name: string): Promise<void> {
  if (!SHOTS) return
  await page.screenshot({ path: join(SHOTS, `${name}.png`) })
  const b = (await bar(page).boundingBox())!
  await page.screenshot({
    path: join(SHOTS, `${name}-close.png`),
    clip: { x: b.x, y: b.y, width: 260, height: Math.min(b.height, 560) }
  })
}

test('reorder by drag, menu and keys; saved, shared and nothing reloads', async () => {
  test.skip(!DATA, 'needs data_copy')
  test.setTimeout(400_000)
  const r = rig()
  if (SHOTS) mkdirSync(SHOTS, { recursive: true })
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(r.data, f)])
  const sql = (q: string): string =>
    execFileSync('/usr/bin/sqlite3', [join(r.data, 'cove.db'), q], { encoding: 'utf8' })
  const scratch = join(r.tmp, 'proj')
  sql(
    `UPDATE kv SET value='default' WHERE key='space.active'; update chats set provider='claude', cwd=case when cwd is null then null else '${scratch}' end; update workspaces set path='${scratch}';`
  )
  writeFileSync(join(r.pages, 'notes.html'), '<h1>Project notes</h1><p>A saved app.</p>')

  let { app, page } = await r.launch({ COVE_E2E_FAKE_WORKING: '1' })
  const size = async (w: number, h: number): Promise<void> => {
    await app.evaluate(
      ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h),
      [w, h]
    )
    await page.waitForTimeout(600)
  }
  const project = async (): Promise<void> => {
    const row = page
      .getByTestId('sidebar-conductor-row')
      .filter({ hasText: 'superagent' })
      .first()
    await row.locator('.sidebar-conductor-name').click()
    await expect(bar(page)).toBeVisible()
  }
  /** Close whatever the copied desk had open. */
  const closeAll = async (): Promise<void> => {
    const board = page.locator('.board-close:visible')
    if (await board.count()) await board.first().click()
    for (const t of ['files', 'board', 'term', 'browser']) {
      const b = bar(page).locator(`[data-tab="${t}"][aria-pressed="true"]`)
      if (await b.count()) await b.click()
    }
  }
  const makeApp = (i: number): Promise<string> =>
    page.evaluate(
      async (i) =>
        (await window.cove.userApps.make(`Make me an app for Project notes ${i}. page:notes`))!.id,
      i
    )
  const pageFollows = async (): Promise<void> => {
    const strip = await order(page)
    await bar(page).getByRole('button', { name: 'Add agents and tools', exact: true }).click()
    const yours = page.getByRole('region', { name: 'Your agents' })
    await expect(yours).toBeVisible()
    const read = (sel: string, attr: string): Promise<(string | null)[]> =>
      yours.locator(sel).evaluateAll((els, a) => els.map((e) => e.getAttribute(a)), attr)
    expect(await read('[data-app-id]', 'data-app-id')).toEqual(
      strip.filter((i) => !TOOLS.includes(i))
    )
    expect((await read('[data-builtin]', 'data-builtin')).filter((i) => i !== 'builds')).toEqual(
      strip.filter((i) => TOOLS.includes(i) && i !== 'builds')
    )
    await project()
  }

  try {
    await project()
    await closeAll()
    const own: string[] = []
    for (let i = 0; i < 3; i++) own.push(await makeApp(i))
    await page.waitForTimeout(1500)
    await project()
    await expect.poll(() => order(page)).toEqual(expect.arrayContaining(own))
    await closeAll()
    // Never reordered: today's order, and nothing new in the saved list.
    const start = await order(page)
    expect(start.filter((i) => own.includes(i))).toEqual(own)
    expect(start.indexOf('files')).toBe(start.indexOf(own[2]) + 1)
    expect(start.filter((i) => TOOLS.includes(i))).toEqual(TOOLS.filter((i) => start.includes(i)))
    expect((await saved(page)).order).toBeUndefined()
    for (const t of ['light', 'dark']) {
      await theme(app, page, t)
      await picture(page, `before-${t}`)
    }

    // A small movement stays a click.
    const at = await centre(slot(page, 'board'))
    await page.mouse.move(at.x, at.y)
    await page.mouse.down()
    await page.mouse.move(at.x, at.y + 3)
    await page.mouse.up()
    await expect(bar(page).locator('[data-tab="board"]')).toHaveAttribute('aria-pressed', 'true')
    await bar(page).locator('[data-tab="board"]').click()
    expect(await order(page)).toEqual(start)

    // Drag: carried up over an own app. Others make room; a dashed slot; nothing opens.
    await carry(page, 'term', own[1])
    await expect(page.locator('.strip-ghost')).toBeVisible()
    await expect(slot(page, 'term')).toHaveClass(/landing/)
    await page.waitForTimeout(400)
    const slotAt = await centre(slot(page, 'term'))
    const ghostAt = await centre(page.locator('.strip-ghost'))
    expect(Math.abs(slotAt.y - ghostAt.y)).toBeLessThan(20)
    expect(Math.abs(slotAt.x - ghostAt.x)).toBeLessThan(2)
    await picture(page, 'dragging-dark')
    await theme(app, page, 'light')
    await picture(page, 'dragging-light')
    // Esc puts it back.
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await expect(page.locator('.strip-ghost')).toHaveCount(0)
    await page.waitForTimeout(300)
    expect(await order(page)).toEqual(start)

    await drag(page, 'term', own[1])
    let now = await order(page)
    expect(now.indexOf('term')).toBe(start.indexOf(own[1]))
    expect(now.indexOf(own[1])).toBe(start.indexOf(own[1]) + 1)
    await expect(bar(page).locator('[data-tab="term"]')).toHaveAttribute('aria-pressed', 'false')
    // And an own app down among the tools.
    await drag(page, own[0], 'browser')
    now = await order(page)
    expect(now.indexOf(own[0])).toBeGreaterThan(now.indexOf('files'))
    await expect(page.locator('.strip-app-surface:visible')).toHaveCount(0)
    await expect(bar(page).locator('button').last()).toHaveAttribute('aria-label', 'Add agents and tools')
    for (const t of ['light', 'dark']) {
      await theme(app, page, t)
      await picture(page, `after-${t}`)
    }
    await pageFollows()

    // While an own app is open: it is not closed, reloaded or switched.
    await bar(page).locator(`[data-strip-app="${own[2]}"]`).click()
    await expect(page.locator('.strip-app-surface:visible')).toBeVisible()
    await expect.poll(() => inApp(app, own[2], 'document.title')).not.toBe('(not open)')
    await page.waitForTimeout(1500)
    await inApp(app, own[2], 'window.__mark = 7')
    await drag(page, own[2], 'contacts')
    await drag(page, 'files', own[1])
    await expect(bar(page).locator(`[data-strip-app="${own[2]}"]`)).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    await expect(page.locator('.strip-app-surface:visible')).toBeVisible()
    expect(await inApp(app, own[2], 'window.__mark')).toBe(7)
    await bar(page).locator(`[data-strip-app="${own[2]}"]`).click()

    // A terminal open, and another pane beside it.
    await bar(page).locator('[data-tab="term"]').click()
    await bar(page)
      .locator('[data-tab="files"]')
      .click({ modifiers: ['Alt'] })
    await drag(page, 'term', 'contacts')
    for (const t of ['term', 'files'])
      await expect(bar(page).locator(`[data-tab="${t}"]`)).toHaveAttribute('aria-pressed', 'true')
    await closeAll()

    // The menu.
    const item = (name: string): Locator => page.getByRole('menuitem', { name, exact: true })
    let before = await order(page)
    for (const t of ['light', 'dark']) {
      await theme(app, page, t)
      await slot(page, before[0]).locator('button').click({ button: 'right' })
      await expect(item('Move up')).toBeDisabled()
      await expect(item('Move down')).toBeEnabled()
      await picture(page, `menu-${t}`)
      await page.keyboard.press('Escape')
      await expect(item('Move up')).toHaveCount(0)
    }
    await slot(page, before[0]).locator('button').click({ button: 'right' })
    await item('Move down').click()
    expect((await order(page)).slice(0, 2)).toEqual([before[1], before[0]])
    before = await order(page)
    await slot(page, 'contacts').locator('button').click({ button: 'right' })
    await item('Move up').click()
    expect((await order(page)).indexOf('contacts')).toBe(before.indexOf('contacts') - 1)

    // The keyboard, twice in a row: focus stays on the icon.
    before = await order(page)
    await slot(page, before[0]).locator('button').focus()
    await page.keyboard.press('Alt+ArrowDown')
    await expect(slot(page, before[0]).locator('button')).toBeFocused()
    await page.keyboard.press('Alt+ArrowDown')
    await expect.poll(async () => (await order(page)).indexOf(before[0])).toBe(2)
    await expect(slot(page, before[0]).locator('button')).toBeFocused()
    await page.keyboard.press('Alt+ArrowUp')
    await expect.poll(async () => (await order(page)).indexOf(before[0])).toBe(1)
    await expect(page.locator('.strip-app-surface:visible')).toHaveCount(0)

    // Reduced motion: nothing slides.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    before = await order(page)
    await carry(page, before[0], before[2])
    for (const id of before.slice(0, 3))
      expect(await slot(page, id).evaluate((e) => (e as HTMLElement).style.transition)).toBe('')
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await page.emulateMedia({ reducedMotion: null })

    // Removed and added again: back in its place.
    before = await order(page)
    await slot(page, own[1]).locator('button').click({ button: 'right' })
    await item('Remove from Your agents').click()
    await expect(slot(page, own[1])).toHaveCount(0)
    await bar(page).getByRole('button', { name: 'Add agents and tools', exact: true }).click()
    await page
      .getByRole('region', { name: 'Ready to add' })
      .locator(`[data-app="${own[1]}"] .appsp-bt`)
      .click()
    await project()
    expect(await order(page)).toEqual(before)

    // Another project has the same order; a new app comes after the own apps.
    const rows = page.getByTestId('sidebar-conductor-row')
    const other = (await rows.allInnerTexts()).findIndex((t) => !t.includes('superagent'))
    expect(other).toBeGreaterThanOrEqual(0)
    await rows.nth(other).locator('.sidebar-conductor-name').click()
    // Builds shows only where a project ships.
    await expect
      .poll(async () => (await order(page)).filter((i) => i !== 'builds'))
      .toEqual(before.filter((i) => i !== 'builds'))
    await project()
    const fresh = await makeApp(3)
    await page.waitForTimeout(1500)
    await project()
    await expect(slot(page, fresh)).toBeVisible()
    await closeAll()
    now = await order(page)
    const lastOwn = before.filter((i) => own.includes(i)).at(-1)!
    expect(now.indexOf(fresh)).toBe(now.indexOf(lastOwn) + 1)
    own.push(fresh)

    // After a restart.
    const beforeRestart = await order(page)
    await app.close()
    ;({ app, page } = await r.launch({ COVE_E2E_FAKE_WORKING: '1' }))
    await project()
    await expect.poll(() => order(page)).toEqual(beforeRestart)

    // A long strip: it scrolls, and an icon carried to the edge takes the list along.
    await closeAll()
    for (let i = 4; i < 17; i++) own.push(await makeApp(i))
    await page.waitForTimeout(1500)
    await project()
    await closeAll()
    await size(900, 520)
    await theme(app, page, 'light')
    await expect.poll(() => bar(page).evaluate((e) => e.scrollHeight > e.clientHeight)).toBe(true)
    await bar(page).evaluate((e) => (e.scrollTop = 0))
    const long = await order(page)
    const from = await centre(slot(page, long[1]))
    const box = (await bar(page).boundingBox())!
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x, box.y + box.height - 4, { steps: 15 })
    await expect
      .poll(() => bar(page).evaluate((e) => e.scrollHeight - e.clientHeight - e.scrollTop), {
        timeout: 15_000
      })
      .toBeLessThan(2)
    await page.mouse.move(from.x, box.y + box.height - 40, { steps: 3 })
    await page.waitForTimeout(400)
    await picture(page, 'long-dragging-light')
    await page.mouse.up()
    await page.waitForTimeout(400)
    now = await order(page)
    expect(now.indexOf(long[1])).toBeGreaterThan(long.length - 5)
    expect(now).toHaveLength(long.length)
    for (const t of ['light', 'dark']) {
      await theme(app, page, t)
      await bar(page).evaluate((e) => (e.scrollTop = 0))
      await picture(page, `long-${t}`)
    }
  } finally {
    await app.close()
  }
})
