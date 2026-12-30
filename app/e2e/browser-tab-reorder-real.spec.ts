import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { rig } from './_user-apps'

/**
 * The browser pane's tabs in the person's own order, on a copy of real data (COVE_PERF_DATA from
 * data_copy), with stand-in agents, an empty home and made-up local pages. TAB_SHOTS = a folder
 * kept out of git.
 */
const DATA = process.env.COVE_PERF_DATA
const SHOTS = process.env.TAB_SHOTS

const TITLES = [
  'Release Superagent 2.1.37 · pungme/superagent-desktop',
  'Inbox (3)',
  'Product board',
  'Releases',
  'A very long page title that will certainly not fit inside any one tab at all'
]
const title = (i: number): string => TITLES[i] ?? `Page ${i + 1}: notes`
const COLORS = ['#e5484d', '#3d82e8', '#12a594', '#d8873a', '#7c6cf0']

const strip = (page: Page): Locator => page.locator('.cbt-strip:visible').first()
const tabs = (page: Page): Locator => strip(page).locator('.cbt-tab')
const ids = (page: Page): Promise<string[]> =>
  tabs(page).evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.tabId!))
const tab = (page: Page, id: string): Locator => strip(page).locator(`[data-tab-id="${id}"]`)
const on = (page: Page): Promise<string | null> =>
  strip(page).locator('.cbt-tab.on').getAttribute('data-tab-id')
const item = (page: Page, name: string): Locator =>
  page.getByRole('menuitem', { name, exact: true })
const centre = async (l: Locator): Promise<{ x: number; y: number }> => {
  const b = (await l.boundingBox())!
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
}
/** Press on `id`, carry it to the middle of `over`; the button stays down. */
async function carry(page: Page, id: string, over: string): Promise<void> {
  const from = await centre(tab(page, id))
  const to = await centre(tab(page, over))
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y + 30, { steps: 12 })
}
async function drag(page: Page, id: string, over: string): Promise<void> {
  await carry(page, id, over)
  await page.mouse.up()
  await expect(strip(page).locator('.carried')).toHaveCount(0)
  await page.waitForTimeout(250)
}

/** The window's HTML with each visible native page view drawn where it sits. */
async function picture(app: ElectronApplication, page: Page, name: string): Promise<void> {
  if (!SHOTS) return
  await page.waitForTimeout(500)
  const parts = await app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    const [cw, ch] = win.getContentSize()
    const main = await win.webContents.capturePage()
    const out = [{ png: main.toPNG().toString('base64'), x: 0, y: 0, w: cw, h: ch }]
    for (const v of win.contentView.children as Electron.WebContentsView[]) {
      if (!v.webContents || !v.getVisible() || !/^http/.test(v.webContents.getURL())) continue
      const b = v.getBounds()
      if (b.width < 2 || b.x < 0 || b.x + 40 > cw) continue
      v.webContents.setBackgroundThrottling(false)
      v.webContents.invalidate()
      await new Promise((r) => setTimeout(r, 400))
      const img = await v.webContents.capturePage(undefined, { stayHidden: true })
      out.push({ png: img.toPNG().toString('base64'), x: b.x, y: b.y, w: b.width, h: b.height })
    }
    return out
  })
  const json = join(SHOTS, `${name}.layers.json`)
  writeFileSync(json, JSON.stringify(parts))
  execFileSync('python3', [
    join(__dirname, '..', 'scripts', '_compose-layers.py'),
    json,
    join(SHOTS, `${name}.png`)
  ])
  rmSync(json)
  const b = (await strip(page).boundingBox())!
  await page.screenshot({
    path: join(SHOTS, `${name}-row.png`),
    clip: { x: b.x, y: b.y, width: b.width, height: b.height }
  })
}
const theme = async (app: ElectronApplication, page: Page, t: string): Promise<void> => {
  await app.evaluate(
    ({ BrowserWindow }, theme) =>
      BrowserWindow.getAllWindows()[0].webContents.send('app:set-theme', { theme }),
    t
  )
  await expect(page.locator('html')).toHaveAttribute('data-theme', t)
  await page.waitForTimeout(700)
}

/** The browser tools an agent of this chat is given, called the way it calls them. */
async function paneTools(
  log: string,
  page: Page,
  workspaceId: string,
  chatId: string
): Promise<(name: string, args: object) => Promise<string>> {
  const before = existsSync(log) ? readFileSync(log, 'utf8').length : 0
  await page.evaluate((o) => window.cove.agentStart(o), { chatId, workspaceId })
  let config = ''
  await expect
    .poll(
      () => {
        for (const l of readFileSync(log, 'utf8').slice(before).split('\n').filter(Boolean)) {
          const args: string[] = JSON.parse(l).args ?? []
          if (args.includes('--mcp-config')) config = args[args.indexOf('--mcp-config') + 1]
        }
        return config
      },
      { timeout: 20_000 }
    )
    .not.toBe('')
  const servers = JSON.parse(readFileSync(config, 'utf8')).mcpServers as Record<
    string,
    { url: string }
  >
  const { url } = Object.values(servers)[0]
  return (name, args) =>
    fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream'
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args }
      })
    }).then((x) => x.text())
}

test('reorder browser tabs by drag, menu and keys; agents keep their tab', async () => {
  test.skip(!DATA, 'needs data_copy')
  test.setTimeout(400_000)
  const r = rig()
  if (SHOTS) mkdirSync(SHOTS, { recursive: true })
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(r.data, f)])
  execFileSync('/usr/bin/sqlite3', [
    join(r.data, 'cove.db'),
    `UPDATE kv SET value='default' WHERE key='space.active'; update chats set provider='claude', cwd=case when cwd is null then null else '${join(r.tmp, 'proj')}' end; update workspaces set path='${join(r.tmp, 'proj')}';`
  ])

  const server = createServer((req, res) => {
    const icon = /^\/icon(\d+)\.svg/.exec(req.url ?? '')
    const i = Number((icon ?? /^\/p(\d+)/.exec(req.url ?? ''))?.[1] ?? 0)
    if (icon) {
      res.writeHead(200, { 'content-type': 'image/svg+xml' })
      return res.end(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="4" fill="${COLORS[i % 5]}"/></svg>`
      )
    }
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end(
      `<!doctype html><meta charset=utf-8><title>${title(i)}</title><link rel=icon href="/icon${i}.svg"><body style="margin:0;padding:40px;font:600 24px system-ui;background:#eef4ff;color:#17304f">${title(i)}</body>`
    )
  })
  await new Promise<void>((res) => server.listen(0, '127.0.0.1', () => res()))
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`

  let { app, page } = await r.launch({ COVE_E2E_FAKE_WORKING: '1' })
  const size = async (w: number, h: number): Promise<void> => {
    await app.evaluate(
      ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h),
      [w, h]
    )
    await page.waitForTimeout(800)
  }
  const goto = async (name: string): Promise<void> => {
    await page
      .getByTestId('sidebar-conductor-row')
      .filter({ hasText: name })
      .first()
      .locator('.sidebar-conductor-name')
      .click()
    await page.waitForTimeout(800)
  }
  const showBrowser = async (): Promise<void> => {
    await goto('superagent')
    const b = page.locator('.desk-tabs:visible [data-tab="browser"]').first()
    if ((await b.getAttribute('aria-pressed')) !== 'true') await b.click()
    await expect(strip(page)).toBeVisible()
  }
  /** A value left on the page: gone if the page is ever loaded again. */
  const inPage = (i: number, code: string): Promise<unknown> =>
    app.evaluate(
      async ({ webContents }, { end, code }) => {
        const wc = webContents.getAllWebContents().find((w) => w.getURL().endsWith(end))
        return wc ? wc.executeJavaScript(code) : '(not open)'
      },
      { end: `/p${i}`, code }
    )
  const pageShown = (): Promise<string[]> =>
    app.evaluate(({ BrowserWindow }) =>
      (BrowserWindow.getAllWindows()[0].contentView.children as Electron.WebContentsView[])
        .filter((v) => v.getVisible() && v.getBounds().x >= 0 && v.getBounds().width > 2)
        .map((v) => v.webContents.getURL())
        .filter((u) => /\/p\d+$/.test(u))
        .map((u) => u.slice(u.lastIndexOf('/')))
    )
  const command = (cmd: { basePaneId: string; op: string; url?: string }): Promise<void> =>
    app.evaluate(({ BrowserWindow }, c) => {
      BrowserWindow.getAllWindows()[0].webContents.send('browser:tabs-command', c)
    }, cmd)

  try {
    await showBrowser()
    // Whatever tabs the copied chat had open: start from one.
    while ((await tabs(page).count()) > 1) await tabs(page).last().locator('.cbt-tab-x').click()
    const pane = (await ids(page))[0]
    const [ws, chat] = pane.split('::')
    const tool = await paneTools(r.log, page, ws, chat)
    await tool('browser_navigate', { url: `${base}/p0` })
    await expect(tabs(page).first()).toContainText(title(0), { timeout: 15_000 })

    await expect(tabs(page).first().locator('img.cbt-tab-icon')).toHaveAttribute(
      'src',
      /127\.0\.0\.1|^data:/,
      { timeout: 15_000 }
    )
    expect(await inPage(0, 'location.hostname')).toBe('127.0.0.1')

    // Two tabs, as in the person's screenshot: one page and an empty "New tab".
    await strip(page).locator('.cbt-new').click()
    await expect(tabs(page)).toHaveCount(2)
    const two = await ids(page)
    for (const t of ['light', 'dark']) {
      await theme(app, page, t)
      await picture(app, page, `two-before-${t}`)
      await carry(page, two[1], two[0])
      await expect(tab(page, two[1])).toHaveClass(/carried/)
      await picture(app, page, `two-dragging-${t}`)
      await page.mouse.up()
      await page.waitForTimeout(300)
      expect(await ids(page)).toEqual([two[1], two[0]])
      expect(await on(page)).toBe(two[1])
      await picture(app, page, `two-after-${t}`)
      await drag(page, two[1], two[0])
      expect(await ids(page)).toEqual(two)
    }
    await theme(app, page, 'light')

    // Five tabs with titles.
    await tab(page, two[1]).locator('.cbt-tab-x').click()
    for (let i = 1; i < 5; i++) {
      await command({ basePaneId: pane, op: 'open', url: `${base}/p${i}` })
      await expect(tabs(page)).toHaveCount(i + 1)
      await expect(tabs(page).nth(i)).toContainText(title(i), { timeout: 15_000 })
    }
    let now = await ids(page)
    const [t0, t1, t2, t3, t4] = now
    await tab(page, t1).click()
    await expect.poll(pageShown).toEqual(['/p1'])
    await page.waitForTimeout(800)
    for (let i = 0; i < 5; i++) await inPage(i, `window.__mark = ${i + 10}`)

    // A small movement stays a click.
    const at = await centre(tab(page, t2))
    await page.mouse.move(at.x, at.y)
    await page.mouse.down()
    await page.mouse.move(at.x + 3, at.y)
    await page.mouse.up()
    expect(await on(page)).toBe(t2)
    expect(await ids(page)).toEqual(now)
    await tab(page, t1).click()

    // Esc puts it back, and the release afterwards is not a click.
    await carry(page, t3, t0)
    await expect(tab(page, t3)).toHaveClass(/carried/)
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await page.waitForTimeout(400)
    expect(await ids(page)).toEqual(now)
    expect(await on(page)).toBe(t1)

    // What an agent was told before the person moved things. A number is the tab's, not its place,
    // and a closed tab's number (the second of the two above) is not handed out again.
    const listNow = (): Promise<string> => tool('browser_tabs', {})
    const first = await listNow()
    const num = [0, 1, 2, 3, 4].map((i) => {
      const m = new RegExp(`(\\d+): ${title(i).slice(0, 20).replace(/[()]/g, '\\$&')}`).exec(first)
      expect(m, `${title(i)} in ${first}`).not.toBeNull()
      return Number(m![1])
    })
    // Gaps are the closed tabs'.
    expect(num).toEqual([...new Set(num)].sort((x, y) => x - y))
    expect(num[1]).toBeGreaterThan(1)
    await tool('browser_switch_tab', { index: num[3] })
    await expect.poll(() => on(page)).toBe(t3)
    await tab(page, t1).click()

    // Drag a quiet tab to the front: it does not become the page shown.
    await drag(page, t4, t0)
    expect(await ids(page)).toEqual([t4, t0, t1, t2, t3])
    expect(await on(page)).toBe(t1)
    await expect.poll(pageShown).toEqual(['/p1'])
    // And the shown one to the end.
    await drag(page, t1, t3)
    expect(await ids(page)).toEqual([t4, t0, t2, t3, t1])
    expect(await on(page)).toBe(t1)
    await expect.poll(pageShown).toEqual(['/p1'])

    // The agent's numbers still name the same pages, and it stayed on its own tab.
    const listed = await listNow()
    for (let i = 0; i < 5; i++) expect(listed).toContain(`${num[i]}: ${title(i).slice(0, 20)}`)
    expect(listed.indexOf('A very long')).toBeLessThan(listed.indexOf('Release Superagent'))
    expect(listed).toMatch(new RegExp(`${num[3]}: Releases[^\\\\]*yours`))
    await tool('browser_switch_tab', { index: num[0] })
    await expect.poll(() => on(page)).toBe(t0)
    await tool('browser_switch_tab', { index: num[3] })
    await expect.poll(() => on(page)).toBe(t3)
    await tab(page, t1).click()

    // The menu.
    for (const t of ['light', 'dark']) {
      await theme(app, page, t)
      await tab(page, t4).click({ button: 'right' })
      await expect(item(page, 'Move Tab Left')).toBeDisabled()
      await expect(item(page, 'Move Tab Right')).toBeEnabled()
      await picture(app, page, `menu-${t}`)
      await page.keyboard.press('Escape')
      await expect(item(page, 'Move Tab Right')).toHaveCount(0)
    }
    await theme(app, page, 'light')
    await tab(page, t4).click({ button: 'right' })
    await item(page, 'Move Tab Right').click()
    expect(await ids(page)).toEqual([t0, t4, t2, t3, t1])
    expect(await on(page)).toBe(t1)

    // The keyboard, twice in a row: focus stays on the tab.
    await tab(page, t0).focus()
    await page.keyboard.press('Alt+ArrowRight')
    await expect(tab(page, t0)).toBeFocused()
    await page.keyboard.press('Alt+ArrowRight')
    await expect.poll(async () => (await ids(page)).indexOf(t0)).toBe(2)
    await expect(tab(page, t0)).toBeFocused()
    await page.keyboard.press('Alt+ArrowLeft')
    await expect.poll(async () => (await ids(page)).indexOf(t0)).toBe(1)
    expect(await on(page)).toBe(t1)
    await expect(tab(page, t0)).toHaveAttribute('aria-label', `${title(0)}, tab 2 of 5`)
    await page.keyboard.press('Enter')
    await expect.poll(() => on(page)).toBe(t0)
    await tab(page, t1).click()

    // No page was loaded again.
    for (let i = 0; i < 5; i++) expect(await inPage(i, 'window.__mark')).toBe(i + 10)

    // Reduced motion: nothing slides.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    now = await ids(page)
    await carry(page, now[0], now[2])
    for (const id of now.slice(0, 3))
      expect(await tab(page, id).evaluate((e) => (e as HTMLElement).style.transition)).toBe('')
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await page.emulateMedia({ reducedMotion: null })

    // Another project and back, then a restart: the order stays.
    now = await ids(page)
    const rows = page.getByTestId('sidebar-conductor-row')
    const other = (await rows.allInnerTexts()).findIndex((t) => !t.includes('superagent'))
    await rows.nth(other).locator('.sidebar-conductor-name').click()
    await page.waitForTimeout(1500)
    await showBrowser()
    expect(await ids(page)).toEqual(now)
    await app.close()
    ;({ app, page } = await r.launch({ COVE_E2E_FAKE_WORKING: '1' }))
    await showBrowser()
    await expect.poll(() => ids(page)).toEqual(now)

    // Close and + still work after a restart and a reorder.
    // (A crowded quiet tab is its icon only: show it first, then it has its ×.)
    await tab(page, now[1]).click()
    await tab(page, now[1]).locator('.cbt-tab-x').click()
    await expect(tabs(page)).toHaveCount(4)
    await strip(page).locator('.cbt-new').click()
    await expect(tabs(page)).toHaveCount(5)

    // Fifteen tabs, narrow and wide.
    for (let i = 5; i < 15; i++) {
      await command({ basePaneId: pane, op: 'open', url: `${base}/p${i}` })
      await expect(tabs(page)).toHaveCount(i + 1)
      await page.waitForTimeout(350)
    }
    await page.waitForTimeout(2000)
    for (const [w, name] of [
      [1800, 'wide'],
      [1000, 'narrow']
    ] as const) {
      await size(w, 800)
      for (const t of ['light', 'dark']) {
        await theme(app, page, t)
        await strip(page).evaluate((e) => (e.scrollLeft = 0))
        const list = await ids(page)
        await picture(app, page, `fifteen-${name}-before-${t}`)
        await carry(page, list[1], list[4])
        await expect(tab(page, list[1])).toHaveClass(/carried/)
        await picture(app, page, `fifteen-${name}-dragging-${t}`)
        await page.mouse.up()
        await page.waitForTimeout(400)
        // The row stays where the person dropped it, not back at the selected tab.
        expect(await strip(page).evaluate((e) => e.scrollLeft)).toBe(0)
        await picture(app, page, `fifteen-${name}-after-${t}`)
        const after = await ids(page)
        expect(after).toHaveLength(15)
        expect(after.indexOf(list[1])).toBe(4)
      }
    }

    // A row longer than the pane scrolls under a tab carried to its edge.
    await theme(app, page, 'light')
    await size(760, 700)
    const over = (): Promise<number> => strip(page).evaluate((e) => e.scrollWidth - e.clientWidth)
    expect(await over()).toBeGreaterThan(20)
    await strip(page).evaluate((e) => (e.scrollLeft = 0))
    const long = await ids(page)
    const from = await centre(tab(page, long[0]))
    const box = (await strip(page).boundingBox())!
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width - 4, from.y, { steps: 15 })
    await expect
      .poll(() => strip(page).evaluate((e) => e.scrollWidth - e.clientWidth - e.scrollLeft), {
        timeout: 15_000
      })
      .toBeLessThan(2)
    await page.mouse.move(box.x + box.width - 60, from.y, { steps: 3 })
    await picture(app, page, 'long-dragging-light')
    await page.mouse.up()
    await page.waitForTimeout(400)
    expect((await ids(page)).indexOf(long[0])).toBeGreaterThan(long.length - 6)
  } finally {
    await app.close()
    server.close()
  }
})
