import { expect, test, type Locator } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { rig, shoot } from './_user-apps'

/**
 * "Apps -> Agents", "its agent store" (2026-12-31): the page, the sidebar and quick search say agents, "apps" still
 * finds the page, and what a Conductor started is never listed under the same name. No click and no key is sent.
 * AGENTS_SHOTS=<folder> saves pictures, light and dark, wide and narrow; COVE_PERF_DATA=<data_copy> adds a run on a
 * clone of real data (its pictures show real names: keep them out of git).
 */
const DATA = process.env.COVE_PERF_DATA
const SHOTS = process.env.AGENTS_SHOTS

for (const real of [false, true])
  for (const theme of ['light', 'dark'] as const)
    test(`the agent store by its new name, ${real ? 'real data' : 'made-up data'}, ${theme}`, async () => {
      test.skip(real && !DATA, 'set COVE_PERF_DATA')
      test.setTimeout(180_000)
      const r = rig()
      if (real) {
        for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(DATA!, f), join(r.data, f)])
        // No agent of the clone may work in a real folder.
        const scratch = join(r.tmp, 'proj')
        execFileSync('/usr/bin/sqlite3', [
          join(r.data, 'cove.db'),
          `update chats set provider='claude', cwd=case when cwd is null then null else '${scratch}' end; update workspaces set path='${scratch}'; update routines set enabled=0;`
        ])
      }
      const { app, page } = await r.launch()
      const width = async (w: number): Promise<void> => {
        await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setSize(w, 900), w)
        await page.waitForTimeout(700)
      }
      const shot = async (name: string): Promise<void> => {
        if (!SHOTS) return
        mkdirSync(SHOTS, { recursive: true })
        for (const [size, w] of [['narrow', 800], ['wide', 1440]] as const) {
          await width(w)
          await shoot(app, page, null, join(SHOTS, `${real ? 'real' : 'made-up'}-${name}-${size}-${theme}.png`))
        }
      }
      const search = async (words: string): Promise<void> => {
        if (!(await page.locator('.cmdk-panel').count()))
          await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('menu:command-palette'))
        await page.locator('.cmdk-input').fill(words)
        await page.waitForTimeout(400)
      }
      const opened = async (overlay: string): Promise<void> => {
        await page.evaluate(([t, o]) => {
          localStorage.setItem('cove.theme', t)
          localStorage.setItem('cove.overlay', o)
        }, [theme, overlay])
        await page.reload()
        await page.waitForSelector('.sidebar', { timeout: 60_000 })
        await page.addStyleTag({ content: `.sidebar,body{background:${theme === 'dark' ? '#242426' : '#ededee'}!important}` })
        await page.waitForTimeout(real ? 2500 : 800)
      }
      try {
        await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
        const saysApp = (at: Locator): Promise<string[]> =>
          at.evaluate((el) =>
            [(el as HTMLElement).innerText, ...[...el.querySelectorAll('*')].flatMap((e) => ['aria-label', 'title', 'placeholder'].map((n) => e.getAttribute(n) ?? ''))]
              .join('\n')
              .split('\n')
              .filter((t) => /\bapps?\b/i.test(t) && !t.startsWith('/')) // a folder's path is no wording
          )
        if (!real) for (const c of ['follow-ups', 'bills', 'ship-check', 'invoices']) await page.evaluate((c) => window.cove.userApps.addOurs(c, false), c)
        await opened('apps')
        const store = page.getByTestId('apps-page')
        await expect(store.locator('h1')).toHaveText('Agents that do the work')
        await expect(page.getByTestId('sidebar-apps')).toContainText('Agents')
        // Ship check looks at an app the person builds: that one stays an app.
        if (!real) expect([...new Set((await store.innerText()).match(/.*\bapps?\b.*/gi) ?? [])]).toEqual(['Opens your app like a new user and shows what goes wrong'])
        await shot('page')

        await search('apps')
        const page1 = page.locator('.cmdk-item', { hasText: 'The agent store: yours' })
        await expect(page1).toHaveCount(1)
        // As when it was called Apps: only the Conductor's agents with the word in their title stand above it.
        await expect(page.locator('.cmdk-item').filter({ hasNotText: /Conductor\s*›/ }).first()).toContainText('The agent store: yours')
        await shot('search-apps')
        await search('agents')
        await expect(page1).toHaveCount(1)
        const titles = await page.locator('.cmdk-section-label').allInnerTexts()
        expect(titles.filter((t) => /^(closed )?agents$/i.test(t.trim())), 'a list called only Agents').toEqual([])
        await shot('search-agents')
        await search('')
        await expect(page.locator('.cmdk-section-label', { hasText: 'Your agents' })).toHaveCount(1)
        await shot('search-empty')

        if (!real) {
          // Making one, and one that is open: nothing seen or read aloud says app.
          await opened('apps')
          await page.getByRole('button', { name: 'Create your own' }).click()
          await expect(page.getByRole('dialog')).toBeVisible()
          expect(await saysApp(page.getByRole('dialog'))).toEqual([])
          await shot('create')
          await opened('apps')
          await page.getByRole('region', { name: 'Your agents' }).getByText('Bills', { exact: true }).click()
          await expect(page.getByTestId('apps-page')).toHaveCount(0)
          await page.waitForTimeout(1500)
          expect(await saysApp(page.locator('body'))).toEqual([])
          await shot('open')
          // Ship check's first screen and its page: "app" only for the one it checks.
          await opened('apps')
          await page.getByRole('region', { name: 'Your agents' }).getByText('Ship check', { exact: true }).click()
          await expect(page.getByTestId('app-first')).toBeVisible()
          await page.waitForTimeout(800)
          const CHECKED = [/an? app that is online/i, /^Opening a page can already change something if your app is built that way/, /errors the app hides/, /your app runs its own start command/i, /^Opens your app like a new user/, /opens your app’s screens like a new user/]
          expect((await saysApp(page.locator('body'))).filter((l) => !CHECKED.some((ok) => ok.test(l)))).toEqual([])
          await shot('ship-check')
          // Get my invoices, beside it on the page: its first screen.
          await opened('apps')
          await page.getByRole('region', { name: 'Your agents' }).getByText('Get my invoices', { exact: true }).click()
          await expect(page.getByTestId('app-first')).toBeVisible()
          await page.waitForTimeout(800)
          expect(await saysApp(page.locator('body'))).toEqual([])
          await shot('invoices')
          // Meetings, which Superagent draws itself: opened from here, and nothing in it is pressed.
          await page.evaluate(async () => {
            const m = await window.cove.userApps.addOurs('meetings', false)
            window.cove.userApps.open(m!.id)
          })
          await expect(page.getByTestId('meetings').locator('h1')).toBeVisible({ timeout: 20_000 })
          expect(await saysApp(page.locator('body'))).toEqual([])
          await expect(page.getByTestId('app-agent')).toHaveCount(0)
          // The start ready agents share is not a way into it.
          const no = await page.evaluate(async () => {
            const m = (await window.cove.userApps.list()).find((a) => a.catalogId === 'meetings')!
            return window.cove.userApps.start(m.id, { words: 'record this' })
          })
          expect(no).toEqual({ ok: false, why: 'It starts from its own button.' })
          await shot('meetings')
          // Get my invoices: its start screen, and nothing on it is pressed.
          await page.evaluate(async () => {
            const m = await window.cove.userApps.addOurs('invoices', false)
            window.cove.userApps.open(m!.id)
          })
          await expect(page.getByTestId('app-month').filter({ visible: true })).toBeVisible({ timeout: 20_000 })
          expect(await saysApp(page.locator('body'))).toEqual([])
          await shot('invoices')
        }

        if (real) {
          // The Conductor with its own list, beside the sidebar's Agents.
          await opened('')
          const dir = await page.evaluate(() => window.cove.conductorDirectory())
          const most = [...dir].sort((a, b) => b.agents.length - a.agents.length)[0]
          await page.evaluate(() => localStorage.setItem('cove.e2e', '1'))
          await opened('')
          await page.evaluate(([ws, chat]) => {
            const s = (window as unknown as { __store: { getState: () => { setActive: (w: string) => void; selectChat: (w: string, c: string) => void } } }).__store.getState()
            s.setActive(ws)
            s.selectChat(ws, chat)
          }, [most.workspaceId, most.mainChatId])
          await page.waitForTimeout(2500)
          await expect(page.locator('.cd-h2:visible').first()).toContainText('Conductor agents')
          await shot('conductor')
        }
      } finally {
        await app.close()
      }
    })
