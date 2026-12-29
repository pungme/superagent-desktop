import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { rig, shoot, inApp } from './_user-apps'

const DATA = process.env.COVE_PERF_DATA
const SHOTS = process.env.STRIP_SHOTS
const KEY = 'cove.stripApps.v1'

test('new installation starts with zero apps through onboarding', async () => {
  const r = rig()
  const { app, page } = await r.launch()
  try {
    expect(await page.evaluate((k) => JSON.parse(localStorage.getItem(k)!), KEY)).toEqual({
      builtins: [],
      removed: []
    })
    await page.getByTestId('sidebar-apps').click()
    await expect(page.getByRole('region', { name: 'Your apps' })).toContainText('None yet')
    for (const name of ['Files', 'Todo', 'Terminal', 'Browser', 'Contacts', 'Builds'])
      await expect(page.getByRole('button', { name: `Add ${name}`, exact: true })).toBeVisible()
    for (const name of ['Files', 'Todo', 'Terminal', 'Browser'])
      await page.getByRole('button', { name: `Add ${name}`, exact: true }).click()
    await expect(
      page.getByRole('region', { name: 'Your apps' }).locator('[data-builtin]')
    ).toHaveCount(4)
    await page.reload()
    await page.getByTestId('sidebar-apps').click()
    await expect(
      page.getByRole('region', { name: 'Your apps' }).locator('[data-builtin]')
    ).toHaveCount(4)
  } finally {
    await app.close()
  }
})

test('real stores: membership, temporary tools, own panes and 0/4/12 apps', async () => {
  test.skip(!DATA || !SHOTS, 'needs data_copy and STRIP_SHOTS')
  test.setTimeout(300_000)
  const r = rig()
  mkdirSync(SHOTS!, { recursive: true })
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(r.data, f)])
  const sql = (q: string): string =>
    execFileSync('/usr/bin/sqlite3', [join(r.data, 'cove.db'), q], { encoding: 'utf8' })
  const scratch = join(r.tmp, 'proj')
  sql(
    `UPDATE kv SET value='default' WHERE key='space.active'; update chats set provider='claude', cwd=case when cwd is null then null else '${scratch}' end; update workspaces set path='${scratch}';`
  )
  writeFileSync(
    join(r.pages, 'notes.html'),
    '<h1>Project notes</h1><p>A saved app beside the project chat.</p>'
  )
  const counts = sql('select count(*) from chats; select count(*) from workspaces;')
  const shapes = execFileSync(
    '/usr/bin/sqlite3',
    [
      join(r.data, 'transcripts.sqlite'),
      `select count(*), max(length(data)), sum(data like '%error%'), sum(data like '%image%') from transcript_items;`
    ],
    { encoding: 'utf8' }
  )
  writeFileSync(
    join(SHOTS!, 'copied-data-counts.txt'),
    'chats / projects:\n' +
      counts +
      'messages / longest JSON row / error rows / image rows:\n' +
      shapes
  )
  let { app, page } = await r.launch({ COVE_E2E_FAKE_WORKING: '1', FAKE_MS: '120000' })
  const bar = () => page.locator('.desk-tabs:visible').first()
  const project = async (): Promise<void> => {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    const row = page.getByTestId('sidebar-conductor-row').filter({ hasText: 'superagent' }).first()
    await row.locator('.sidebar-conductor-name').click()
    await expect(bar()).toBeVisible()
  }
  const appsPage = async (): Promise<void> => {
    await bar().getByRole('button', { name: 'Add apps', exact: true }).click()
    await expect(page.getByTestId('apps-page')).toBeVisible()
  }
  const stripOrder = () =>
    bar()
      .locator('button:not([aria-label="Add apps"])')
      .evaluateAll((buttons) =>
        buttons.map(
          (b) =>
            b.getAttribute('data-strip-app') ||
            b.getAttribute('data-tab') ||
            b.getAttribute('aria-label')?.toLowerCase()
        )
      )
  const checkOrder = async (): Promise<void> => {
    const strip = await stripOrder()
    await appsPage()
    const pageOrder = await page
      .getByRole('region', { name: 'Your apps' })
      .locator('[data-app-id], [data-builtin]')
      .evaluateAll((rows) =>
        rows.map((r) => r.getAttribute('data-app-id') || r.getAttribute('data-builtin'))
      )
    expect(pageOrder).toEqual(strip)
    await project()
  }
  const setMembership = async (builtins: string[], removed: string[]): Promise<void> => {
    await page.evaluate(
      ({ key, builtins, removed }) =>
        localStorage.setItem(key, JSON.stringify({ builtins, removed })),
      { key: KEY, builtins, removed }
    )
    await page.reload()
    await page.waitForSelector('.sidebar', { state: 'attached' })
    await project()
    // Close only our copied desk's restored panes (Contacts shares the board surface).
    const boardClose = page.locator('.board-close:visible')
    if (await boardClose.count()) await boardClose.click()
    for (const t of ['files', 'board', 'term', 'browser']) {
      const b = bar().locator(`[data-tab="${t}"][aria-pressed="true"]`)
      if (await b.count()) await b.click()
    }
  }
  try {
    // Existing installs migrate once, retaining built-ins. The rig's onboarding marker is set.
    await page.evaluate((k) => localStorage.removeItem(k), KEY)
    await page.reload()
    await page.waitForSelector('.sidebar', { state: 'attached' })
    expect(
      (await page.evaluate((k) => JSON.parse(localStorage.getItem(k)!), KEY)).builtins
    ).toHaveLength(6)
    const originals = (await page.evaluate(() => window.cove.userApps.list())).map((a) => a.id)
    await setMembership([], originals)
    await expect(bar().locator('button')).toHaveCount(1)
    // A menu still opens a removed terminal, with an in-place keep action.
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('cove:menu-toggle-terminal')))
    await expect(page.getByTestId('terminal-pane').filter({ visible: true })).toBeVisible()
    await page.getByRole('button', { name: 'Keep Terminal in the bar', exact: true }).click()
    await appsPage()
    await expect(
      page
        .getByRole('region', { name: 'Your apps' })
        .getByRole('button', { name: 'Remove Terminal' })
    ).toBeVisible()
    await page.getByRole('button', { name: 'Remove Terminal' }).click()
    await project()
    await expect(bar().getByRole('button', { name: 'Terminal', exact: true })).toHaveCount(0)
    for (const pane of ['files', 'browser', 'contacts']) {
      await page.evaluate(
        (pane) => window.dispatchEvent(new CustomEvent('cove:app-pane', { detail: { pane } })),
        pane
      )
      if (pane === 'files') await expect(page.locator('.files-side:visible')).toBeVisible()
      if (pane === 'browser') await expect(page.locator('.cbt-strip:visible')).toBeVisible()
      if (pane === 'contacts')
        await expect(page.getByTestId('tab-contacts').filter({ visible: true })).toHaveAttribute(
          'aria-selected',
          'true'
        )
    }
    await page.getByRole('button', { name: 'Keep in the bar', exact: true }).click()
    await expect(bar().getByRole('button', { name: 'Contacts', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    await bar().getByRole('button', { name: 'Contacts', exact: true }).click()
    await expect(page.getByTestId('tab-contacts').filter({ visible: true })).toHaveCount(0)
    await bar().getByRole('button', { name: 'Contacts', exact: true }).click()
    await expect(page.getByTestId('tab-contacts').filter({ visible: true })).toHaveAttribute(
      'aria-selected',
      'true'
    )
    await setMembership([], originals)

    const own: string[] = []
    for (const catalog of ['freezer', 'reading-list', 'workout-log', 'birthdays', 'habits']) {
      await page.evaluate((id) => window.cove.userApps.addOurs(id), catalog)
      const all = await page.evaluate(() => window.cove.userApps.list())
      own.push(all.find((a) => a.catalogId === catalog)!.id)
    }
    for (let i = 0; i < 3; i++) {
      const made = await page.evaluate(
        (i) => window.cove.userApps.make(`Make me an app for Project notes ${i}. page:notes`),
        i
      )
      expect(made?.id).toBeTruthy()
      own.push(made!.id)
    }
    await page.waitForTimeout(1000)
    const allIds = (await page.evaluate(() => window.cove.userApps.list())).map((a) => a.id)
    for (const count of [0, 4, 12]) {
      const builtins = count ? ['files', 'board', 'term', 'browser'] : []
      const removed = allIds.filter((id) => count < 12 || !own.includes(id))
      await setMembership(builtins, removed)
      await expect(bar().locator('button')).toHaveCount(count + 1)
      await checkOrder()
      for (const theme of ['light', 'dark']) {
        await app.evaluate(
          ({ BrowserWindow }, theme) =>
            BrowserWindow.getAllWindows()[0].webContents.send('app:set-theme', { theme }),
          theme
        )
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
        for (const width of [1440, 900]) {
          await app.evaluate(
            ({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setSize(w, 720),
            width
          )
          await page.waitForTimeout(1200)
          await shoot(app, page, null, join(SHOTS!, `${count}-apps-${theme}-${width}.png`))
          expect(await bar().evaluate((el) => getComputedStyle(el).overflowY)).toBe('auto')
        }
        await appsPage()
        const yours = page.getByRole('region', { name: 'Your apps' })
        expect(await yours.locator('[data-builtin], [data-app-id]').count()).toBe(count)
        await shoot(app, page, null, join(SHOTS!, `${count}-apps-page-${theme}.png`))
        await project()
      }
    }
    // Twelve fits at the minimum size; twenty exercises the same strip's overflow.
    const overflowIds: string[] = []
    for (let i = 0; i < 8; i++) {
      const made = await page.evaluate(
        (i) => window.cove.userApps.make(`Make me an app for Extra notes ${i}. page:notes`),
        i
      )
      overflowIds.push(made!.id)
    }
    await project()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 480))
    await expect.poll(() => bar().evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
    await bar().evaluate((el) => {
      el.scrollTop = el.scrollHeight
    })
    await expect(bar().getByRole('button', { name: 'Add apps', exact: true })).toBeInViewport()
    await shoot(app, page, null, join(SHOTS!, '20-apps-scroll-dark.png'))
    await setMembership(
      ['files', 'board', 'term', 'browser'],
      [...allIds.filter((id) => !own.includes(id)), ...overflowIds]
    )
    for (const action of ['Remove', 'Add']) {
      await appsPage()
      await page.getByRole('button', { name: `${action} Files`, exact: true }).click()
      await project()
      await checkOrder()
    }
    // A compact mixed list shows the whole order in both pictures, without scrolling.
    const id = own[0]
    const currentIds = (await page.evaluate(() => window.cove.userApps.list())).map((a) => a.id)
    await setMembership(
      ['files', 'board', 'term', 'browser'],
      currentIds.filter((a) => a !== id)
    )
    await checkOrder()
    for (const theme of ['light', 'dark']) {
      await app.evaluate(
        ({ BrowserWindow }, theme) =>
          BrowserWindow.getAllWindows()[0].webContents.send('app:set-theme', { theme }),
        theme
      )
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      await appsPage()
      await page.waitForTimeout(1200)
      await shoot(app, page, null, join(SHOTS!, `mixed-order-page-${theme}.png`))
      await project()
    }
    // Own app opens next to this project's same chat, stores data, is removed and restored.
    await bar().locator(`[data-strip-app="${id}"]`).click()
    await expect(page.locator('.strip-app-surface:visible')).toBeVisible()
    await expect.poll(() => inApp(app, id, 'document.title')).not.toBe('(not open)')
    await inApp(app, id, 'superagent.data.set("strip-check", "kept")')
    for (const theme of ['light', 'dark']) {
      await app.evaluate(
        ({ BrowserWindow }, theme) =>
          BrowserWindow.getAllWindows()[0].webContents.send('app:set-theme', { theme }),
        theme
      )
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      await page.waitForTimeout(1200)
      await shoot(app, page, id, join(SHOTS!, `own-app-beside-chat-${theme}.png`))
    }
    await appsPage()
    const name = await page.evaluate(
      async (id) => (await window.cove.userApps.list()).find((a) => a.id === id)!.name,
      id
    )
    await page.getByRole('button', { name: `Remove ${name}`, exact: true }).click()
    await project()
    await expect(bar().locator(`[data-strip-app="${id}"]`)).toHaveCount(0)
    await checkOrder()
    await appsPage()
    await page.getByRole('button', { name: `Add ${name}`, exact: true }).click()
    await project()
    await checkOrder()
    await bar().locator(`[data-strip-app="${id}"]`).click()
    await expect.poll(() => inApp(app, id, 'superagent.data.get("strip-check")')).toBe('kept')
    await app.close()
    ;({ app, page } = await r.launch({ COVE_E2E_FAKE_WORKING: '1' }))
    await project()
    await expect(bar().locator(`[data-strip-app="${id}"]`)).toBeVisible()
    await checkOrder()
    await bar().locator(`[data-strip-app="${id}"]`).click()
    await expect.poll(() => inApp(app, id, 'superagent.data.get("strip-check")')).toBe('kept')
  } finally {
    await app.close()
  }
})
