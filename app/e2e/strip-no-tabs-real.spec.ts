import { expect, test, type Locator, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { rig, type Rig } from './_user-apps'

/**
 * "redundant here as well lets get rid of the top tabbar switching" (2026-12-30): Todo, Contacts and
 * Builds are switched by their icons in the strip; the pane only says which one it is.
 * COVE_PERF_DATA = a data_copy, STRIP_SHOTS = a folder. STRIP_BEFORE=1 with COVE_APP_OUT = the build
 * before takes the same pictures there and checks nothing.
 */
const DATA = process.env.COVE_PERF_DATA
const SHOTS = process.env.STRIP_SHOTS
const BEFORE = process.env.STRIP_BEFORE === '1'
const KEY = 'cove.stripApps.v1'
const VIEWS = { board: 'Todo', contacts: 'Contacts', builds: 'Builds' } as const
type Pane = keyof typeof VIEWS

const strip = (page: Page): Locator => page.locator('.desk-tabs:visible').first()
const icon = (page: Page, name: string): Locator =>
  strip(page).getByRole('button', { name, exact: true })
const title = (page: Page): Locator => page.locator('[data-testid=board-title]:visible')
const lit = (page: Page): Promise<(string | null)[]> =>
  strip(page)
    .locator('button[aria-pressed="true"]')
    .evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')))
const ask = (page: Page, pane: string): Promise<void> =>
  page.evaluate(
    (pane) => void window.dispatchEvent(new CustomEvent('cove:app-pane', { detail: { pane } })),
    pane
  )

/** The real stores in a fresh copy, with stand-in agents and a stand-in `gh` that never answers. */
function real(): Rig & { sql: (q: string) => string } {
  const r = rig()
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(r.data, f)])
  writeFileSync(join(r.tmp, 'bin', 'gh'), '#!/bin/sh\nexit 1\n')
  chmodSync(join(r.tmp, 'bin', 'gh'), 0o755)
  const sql = (q: string): string =>
    execFileSync('/usr/bin/sqlite3', [join(r.data, 'cove.db'), q], { encoding: 'utf8' }).trim()
  sql(`UPDATE kv SET value='default' WHERE key='space.active';
    UPDATE chats SET provider='claude', cwd=NULL;
    UPDATE workspaces SET path='${join(r.tmp, 'proj')}' WHERE name<>'superagent';
    DELETE FROM kv WHERE key LIKE 'deskTab:%' OR key LIKE 'boardOpen:%' OR key LIKE 'filesOpen:%' OR key LIKE 'openFile:%' OR key LIKE 'deskBeside:%';
    UPDATE contacts SET workspaceId=(SELECT id FROM workspaces WHERE name='superagent')`)
  mkdirSync(SHOTS!, { recursive: true })
  return { ...r, sql }
}
const project = async (page: Page, name = 'superagent'): Promise<void> => {
  await page
    .getByTestId('sidebar-conductor-row')
    .filter({ hasText: name })
    .first()
    .locator('.sidebar-conductor-name')
    .click()
  await expect(strip(page)).toBeVisible()
}

test('pictures: each of the three views, wide and narrow, light and dark', async () => {
  test.skip(!DATA || !SHOTS, 'needs data_copy and STRIP_SHOTS')
  test.setTimeout(180_000)
  const { app, page } = await real().launch({ COVE_E2E_FAKE_WORKING: '1' })
  try {
    await project(page)
    await expect(icon(page, 'Builds')).toBeVisible({ timeout: 20_000 })
    // The picture the person sent: Files, then Contacts. Files must be closed, and have no box.
    await icon(page, 'Files').click()
    await expect.poll(() => lit(page)).toEqual(['Files'])
    await icon(page, 'Contacts').click()
    await expect.poll(() => lit(page)).toEqual(['Contacts'])
    await expect(page.locator('.files-side:visible')).toHaveCount(0)
    // The box fades out; the pointer stays on Contacts, where the click left it.
    await expect(icon(page, 'Files')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    const colours = await strip(page).evaluate((bar) => {
      const box = (n: string): string =>
        getComputedStyle(bar.querySelector(`[aria-label="${n}"]`)!).backgroundColor
      const root = getComputedStyle(document.documentElement)
      return { files: box('Files'), contacts: box('Contacts'), hover: root.getPropertyValue('--hover') }
    })
    console.log('strip colours', JSON.stringify(colours))
    for (const theme of ['light', 'dark']) {
      await app.evaluate(
        ({ BrowserWindow }, theme) =>
          BrowserWindow.getAllWindows()[0].webContents.send('app:set-theme', { theme }),
        theme
      )
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      for (const width of [1440, 900]) {
        await app.evaluate(
          ({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setSize(w, 900),
          width
        )
        for (const pane of Object.keys(VIEWS) as Pane[]) {
          await ask(page, pane)
          await page.waitForTimeout(900)
          if (!BEFORE) {
            await expect(title(page)).toHaveText(VIEWS[pane])
            expect(await lit(page)).toEqual([VIEWS[pane]])
          }
          await page.screenshot({
            path: join(
              SHOTS!,
              `${BEFORE ? 'before' : 'after'}-${VIEWS[pane].toLowerCase()}-${width}-${theme}.png`
            )
          })
        }
      }
    }
  } finally {
    await app.close()
  }
})

test('everything still lands on the right view, and nothing is out of reach', async () => {
  test.skip(!DATA || !SHOTS || BEFORE, 'needs data_copy and STRIP_SHOTS')
  test.setTimeout(240_000)
  const r = real()
  let { app, page } = await r.launch({ COVE_E2E_FAKE_WORKING: '1' })
  const only = async (name: string): Promise<void> => {
    await expect(title(page)).toHaveText(name)
    await expect.poll(() => lit(page)).toEqual([name])
  }
  const membership = (builtins: string[]): Promise<void> =>
    page.evaluate(
      ([k, v]) => localStorage.setItem(k, v),
      [KEY, JSON.stringify({ builtins, removed: [] })]
    )
  try {
    await project(page)
    await expect(icon(page, 'Builds')).toBeVisible({ timeout: 20_000 })
    // The strip switches; a click on the one showing closes it.
    for (const name of ['Todo', 'Contacts', 'Builds', 'Contacts', 'Todo']) {
      await icon(page, name).click()
      await only(name)
      await expect(page.getByRole('tab', { name: 'Contacts' })).toHaveCount(0)
    }
    await icon(page, 'Todo').click()
    await expect(title(page)).toHaveCount(0)

    // An agent's or Today's ask, over another tab; and ⌘K's Todo, which is Todo whatever was last seen.
    await icon(page, 'Files').click()
    for (const pane of ['builds', 'contacts', 'board'] as const) {
      await ask(page, pane)
      await only(VIEWS[pane])
    }
    await icon(page, 'Contacts').click()
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('cove:command-toggle-board')))
    await only('Todo')

    // Beside: ⌥-click puts it next to Files; a plain click then shows it alone.
    await icon(page, 'Files').click()
    await icon(page, 'Contacts').click({ modifiers: ['Alt'] })
    await expect.poll(() => lit(page)).toEqual(['Files', 'Contacts'])
    await expect(icon(page, 'Contacts')).toHaveClass(/beside/)
    await icon(page, 'Builds').click()
    await only('Builds')

    // What was open comes back after a restart, with the sidebar closed too.
    await icon(page, 'Contacts').click()
    await only('Contacts')
    await page.waitForTimeout(800)
    await app.close()
    ;({ app, page } = await r.launch({ COVE_E2E_FAKE_WORKING: '1' }))
    await project(page)
    await only('Contacts')
    await page.evaluate(() => localStorage.setItem('cove.sidebarCollapsed', '1'))
    await page.reload()
    await expect(strip(page)).toBeVisible({ timeout: 30_000 })
    await icon(page, 'Builds').click()
    await only('Builds')
    await page.waitForTimeout(600)
    await page.screenshot({ path: join(SHOTS!, 'after-sidebar-closed.png') })
    await page.evaluate(() => localStorage.setItem('cove.sidebarCollapsed', '0'))

    // Taken out of the strip: still opened when asked for, with its icon while it shows.
    await membership(['files', 'board', 'term', 'browser'])
    await page.reload()
    await page.waitForSelector('.sidebar')
    await project(page)
    await ask(page, 'board')
    await only('Todo')
    await expect(icon(page, 'Contacts')).toHaveCount(0)
    await ask(page, 'contacts')
    await only('Contacts')
    await page.getByRole('button', { name: 'Keep in the bar', exact: true }).click()
    await icon(page, 'Todo').click()
    await expect(icon(page, 'Contacts')).toBeVisible()
    await membership(['files', 'board', 'term', 'browser', 'contacts', 'builds'])

    // A project that ships nothing: no Builds, and a saved one is Todo.
    const none = r.sql("SELECT id FROM workspaces WHERE name='film-projects' LIMIT 1")
    await page.evaluate((id) => {
      localStorage.setItem(`deskTab:${id}`, 'builds')
      localStorage.setItem('cove.e2e', '1')
    }, none)
    await page.reload()
    await page.waitForSelector('.sidebar')
    await project(page, 'film-projects')
    await ask(page, 'builds')
    await only('Todo')
    await expect(icon(page, 'Builds')).toHaveCount(0)

    // A window of a split has no strip: the pane's title is the switch.
    const ws = r.sql("SELECT id FROM workspaces WHERE name='superagent' LIMIT 1")
    const [a, b] = r
      .sql(
        `SELECT id FROM chats WHERE workspaceId='${ws}' AND id NOT IN (SELECT conductorChatId FROM workspaces WHERE conductorChatId IS NOT NULL) ORDER BY rowid DESC LIMIT 2`
      )
      .split('\n')
    for (const width of [2100, 1300]) {
      await app.evaluate(
        ({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setSize(w, 900),
        width
      )
      await page.waitForTimeout(500)
      await page.evaluate(
        ([ws, a, b]) => {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const st = (window as any).__store.getState()
          st.setActive(ws)
          st.selectChat(ws, a)
          st.openBeside(ws, b)
        },
        [ws, a, b]
      )
      await expect(page.locator('.desk-tabs:visible')).toHaveCount(0)
      await ask(page, 'board')
      await expect(title(page)).toContainText('Todo')
      const item = (name: string): Locator => page.getByRole('menuitem', { name, exact: true })
      for (const name of ['Contacts', 'Builds', 'Todo', 'Contacts']) {
        await title(page).getByRole('button').click()
        await item(name).click()
        await expect(title(page)).toContainText(name)
      }
      await page.waitForTimeout(600)
      // The window's one icon for this pane is lit like a tab: the strong fill and the heavier glyph.
      const one = page.locator('.tile-tools:visible [data-board-view=contacts]')
      await expect(one).toHaveClass(/\bon\b/)
      await expect(one).toHaveCSS('background-color', /0\.18\)$/)
      await expect(one.locator('.toolbar-ic')).toHaveCSS('stroke-width', '1.6px')
      for (const theme of ['light', 'dark']) {
        await app.evaluate(
          ({ BrowserWindow }, theme) =>
            BrowserWindow.getAllWindows()[0].webContents.send('app:set-theme', { theme }),
          theme
        )
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
        await title(page).getByRole('button').click()
        await expect(item('Builds')).toBeVisible()
        await page.waitForTimeout(500)
        await page.screenshot({ path: join(SHOTS!, `after-split-${width}-${theme}.png`) })
        await item(theme === 'light' ? 'Builds' : 'Todo').click()
        if (theme === 'light') await ask(page, 'contacts')
      }
    }
  } finally {
    await app.close()
  }
})
