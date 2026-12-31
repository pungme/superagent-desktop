import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { inApp, openFromPage, openPage, rig, shoot } from './_user-apps'

/**
 * Apps as the person sees them, on a clone of real data: the sidebar's one row at every width, the
 * page with 0, 3 and 18 apps, creating one, and changing one by chat, wide and narrow.
 *
 *   COVE_PERF_DATA=<data_copy> APPS_SHOTS=<dir> npx playwright test e2e/apps-look.spec.ts
 *
 * The stand-in is Claude's, so the clone is set to it. Agents are stand-ins, HOME is a scratch folder, and every folder in the clone points at one too.
 */
const DATA = process.env.COVE_PERF_DATA
const SHOTS = process.env.APPS_SHOTS
test.skip(!DATA || !SHOTS, 'set COVE_PERF_DATA and APPS_SHOTS')

const PACK = (more: boolean): string => `<!doctype html><meta charset="utf-8"><meta name="color-scheme" content="light dark"><title>Packing list</title>
<style>body{font:15px/1.5 -apple-system,sans-serif;max-width:620px;margin:0 auto;padding:28px 24px}h1{font-size:24px;margin:0 0 2px}p{margin:0 0 18px;opacity:.65}h2{font-size:13px;margin:20px 0 4px;opacity:.65}label{display:flex;gap:10px;padding:9px 0;border-bottom:1px solid #8883}.bar{height:8px;border-radius:4px;background:#8883;margin:0 0 6px;overflow:hidden}.bar i{display:block;height:100%;width:57%;background:#2f8f5b}</style>
<h1>Lisbon packing list</h1><p>Four days, warm, one evening out</p>
${more ? '<div class="bar"><i></i></div><p>4 of 7 packed</p>' : ''}
${more ? '<h2>Clothes</h2>' : ''}<label><input type="checkbox" checked>Linen shirts</label><label><input type="checkbox" checked>Walking shoes</label><label><input type="checkbox">Swimwear</label>
${more ? '<h2>Bag</h2>' : ''}<label><input type="checkbox" checked>Passport</label><label><input type="checkbox" checked>Charger</label><label><input type="checkbox">Sunscreen</label><label><input type="checkbox">Book for the plane</label>`

const NAMES = 'Freezer,Habits,Birthdays,Reading list,Workout log,Spending,Lisbon packing list,Plant watering,Meal plan for the whole family this winter,Invoices,Book club,Guitar practice,Car costs,Gift ideas,Language cards,Sleep,Recipes,Moving house'.split(',')
const ICONS = ['food', 'check', 'gift', 'book', 'run', 'chart', 'plane', 'leaf', 'food', 'money', 'book', 'music', 'money', 'gift', 'note', 'clock', 'food', 'home']
const COLORS = ['blue', 'green', 'purple', 'graphite']

for (const theme of ['light', 'dark'] as const)
  test(`apps, ${theme}`, async () => {
    test.setTimeout(240_000)
    mkdirSync(SHOTS!, { recursive: true })
    const r = rig()
    for (const f of ['cove.db', 'transcripts.sqlite'])
      execFileSync('cp', ['-c', join(DATA!, f), join(r.data, f)])
    const scratch = join(r.tmp, 'proj')
    execFileSync('/usr/bin/sqlite3', [
      join(r.data, 'cove.db'),
      `update chats set provider='claude', cwd=case when cwd is null then null else '${scratch}' end; update workspaces set path='${scratch}'; delete from user_apps; update kv set value='claude' where key='cove.provider';`
    ])
    writeFileSync(join(r.pages, 'pack.html'), PACK(false))
    writeFileSync(join(r.pages, 'packb.html'), PACK(true))
    const words = 'A packing list for our trip to Lisbon, with things to tick off.'
    const more = 'Show how much is packed, and group clothes and bag.'
    const { app, page } = await r.launch({
      FAKE_MAP: JSON.stringify([
        [words, 'pack', 'Your packing list is ready. Tick things off as you pack.'],
        [more, 'packb', 'Done: a bar shows 4 of 7 packed, and the list is in two groups.']
      ])
    })
    const at = (n: string): string => join(SHOTS!, `${n}-${theme}.png`)
    const size = async (w: number, h = 900): Promise<void> => {
      await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h), [w, h])
      await page.waitForTimeout(500)
    }
    const dress = async (width = 260): Promise<void> => {
      await page.evaluate(
        ([t, w]) => {
          localStorage.setItem('cove.theme', t)
          localStorage.setItem('cove.sidebarWidth', w)
        },
        [theme, String(width)]
      )
      await page.reload()
      await page.waitForSelector('.sidebar', { timeout: 60_000 })
      // A page capture has no vibrancy behind the sidebar.
      await page.addStyleTag({
        content: `.sidebar,body{background:${theme === 'dark' ? '#242426' : '#ededee'}!important}`
      })
      await page.waitForTimeout(900)
    }
    const row = page.getByTestId('sidebar-apps')
    const store = page.getByTestId('apps-page')
    /** Nothing on the page is wider than its room. */
    const fits = async (): Promise<void> =>
      expect(
        await store
          .locator('.appsp-scroll, .appsp-bar, .appsp-mine, .appsp-row')
          .evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.className))
      ).toEqual([])
    try {
      await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
      await dress()
      await row.click()
      await expect(store).toBeVisible()
      await fits()
      await shoot(app, page, null, at('page-0'))

      await page.getByTestId('make-own').click()
      await page.getByTestId('new-app-sheet').locator('textarea').fill(words)
      await page.waitForTimeout(500)
      await shoot(app, page, null, at('create'))
      await page.getByRole('button', { name: /Make it/ }).click()
      const pane = page.locator('[data-testid=app-pane]:visible')
      await expect(pane).toBeVisible()
      const list = (): Promise<{ id: string }[]> => page.evaluate(() => window.cove.userApps.list())
      await expect.poll(async () => (await list()).length).toBe(1)
      const [{ id }] = await list()
      const text = async (): Promise<string> => String(await inApp(app, id, 'document.body.innerText'))
      await expect.poll(text, { timeout: 30_000 }).toContain('Linen shirts')
      await page.evaluate((id) => window.cove.userApps.rename(id, 'Lisbon packing list'), id)
      await page.waitForTimeout(1500)
      await shoot(app, page, id, at('change-1-before'))
      const composer = page.locator('.uapp-desk textarea.easy-input:visible')
      await composer.fill(more)
      await page.waitForTimeout(300)
      await shoot(app, page, id, at('change-2-asking'))
      await page.locator('.uapp-desk button.easy-send:visible').click()
      const source = join(r.data, 'apps', id, 'files', 'index.html')
      await expect.poll(() => readFileSync(source, 'utf8'), { timeout: 30_000 }).toContain('4 of 7 packed')
      // A quiet window is never in front, and a changed app refreshes when its window is.
      await page.waitForTimeout(500)
      await app.evaluate(({ app, BrowserWindow }) => {
        app.emit('browser-window-focus', {}, BrowserWindow.getAllWindows()[0])
      })
      await expect.poll(text, { timeout: 10_000 }).toContain('4 of 7 packed')
      await page.waitForTimeout(1500)
      await shoot(app, page, id, at('change-3-after'))
      await size(800, 760)
      await page.waitForTimeout(700)
      await shoot(app, page, id, at('change-narrow'))
      await size(1440)

      for (const c of ['follow-ups', 'bills']) await page.evaluate((c) => window.cove.userApps.addOurs(c), c)
      await expect.poll(async () => (await list()).length).toBe(3)
      const first = await page.evaluate(
        async () => (await window.cove.userApps.list()).find((a) => a.catalogId === 'follow-ups')!.id
      )
      await openFromPage(page, first)
      await openPage(app, page, first)
      await page.waitForTimeout(1500)
      await shoot(app, page, first, at('ready-one-open'))
      await row.click()
      await expect(store.locator('.appsp-mine')).toHaveCount(3)
      await page.waitForTimeout(400)
      await shoot(app, page, null, at('page-3'))
      await size(800, 700)
      await fits()
      await shoot(app, page, null, at('page-3-narrow'))
      await size(1440)

      // Eighteen, with one that waits for the person and one being changed.
      await app.evaluate(
        ({ ipcMain }, { names, icons, colors }) => {
          ipcMain.removeHandler('user-apps:list')
          ipcMain.handle('user-apps:list', () =>
            names.map((name, i) => ({
              id: `look-${i}`, name, chatId: `look-chat-${i}`, icon: icons[i], color: colors[i % 4],
              position: i, createdAt: 1, updatedAt: 1, undo: i % 2, empty: false,
              origin: i === 7 ? 'received' : i < 5 ? 'ours' : 'made',
              catalogId: ['meetings', 'follow-ups', 'weekly-report', 'research', 'bills'][i] ?? null,
              working: i === 6, unsaved: i === 9
            }))
          )
        },
        { names: NAMES, icons: ICONS, colors: COLORS }
      )
      for (const w of [200, 220, 324, 460]) {
        await dress(w)
        await expect(store.locator('.appsp-mine')).toHaveCount(18)
        await expect(row).toContainText('Not saved')
        const nav = page.locator('.sidebar-top-nav')
        const wrong = await nav.evaluate((n) => {
          const b = [...n.querySelectorAll('button')].map((e) => e.getBoundingClientRect())
          const box = n.getBoundingClientRect()
          return [
            b.length !== 3 && 'not three',
            b.some((r) => r.left < box.left - 1 || r.right > box.right + 1) && 'leaves the sidebar',
            [...n.querySelectorAll('button')].some((e) => e.scrollWidth > e.clientWidth) && 'cut',
            b[1].top !== b[0].top && 'Today and Routines apart',
            (box.width >= 380 ? b[2].top !== b[0].top : b[2].top < b[0].bottom || Math.abs(b[2].right - b[1].right) > 1) &&
              'Apps out of place'
          ].filter(Boolean)
        })
        expect(wrong, `at ${w}`).toEqual([])
        await page.screenshot({ path: at(`sidebar-${w}`), clip: { x: 0, y: 0, width: w + 10, height: 520 } })
        if (w === 220) {
          await fits()
          await shoot(app, page, null, at('page-18'))
          await size(800, 700)
          await fits()
          await shoot(app, page, null, at('page-18-narrow'))
          await size(1440)
        }
      }
    } finally {
      await app.close()
    }
  })
