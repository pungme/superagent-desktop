import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { inApp, rig, shoot } from './_user-apps'

/**
 * The approved mockups' screens in the real app on a clone of real data, light and dark:
 *
 *   COVE_PERF_DATA=<data_copy> APPS_SHOTS=<dir> APPS_PAGE=<spending.html> npx playwright test e2e/user-apps-real.spec.ts
 *
 * Agents are stand-ins, HOME is a scratch folder, and every folder in the clone points at one too.
 */
const DATA = process.env.COVE_PERF_DATA
const SHOTS = process.env.APPS_SHOTS
const PAGE = process.env.APPS_PAGE
test.skip(!DATA || !SHOTS || !PAGE, 'set COVE_PERF_DATA, APPS_SHOTS and APPS_PAGE')

test('the sidebar, the sheet and an app open, on real data', async () => {
  test.setTimeout(240_000)
  mkdirSync(SHOTS!, { recursive: true })
  const r = rig()
  for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(DATA!, f), join(r.data, f)])
  const db = (sql: string): string => execFileSync('/usr/bin/sqlite3', [join(r.data, 'cove.db'), sql], { encoding: 'utf8' })
  const scratch = join(r.tmp, 'proj')
  db(`update chats set provider='claude', cwd=case when cwd is null then null else '${scratch}' end; update workspaces set path='${scratch}'`)
  copyFileSync(PAGE!, join(r.pages, 'spending.html'))
  for (const n of ['habits', 'lisbon']) writeFileSync(join(r.pages, `${n}.html`), `<title>${n}</title><h1>${n}</h1>`)
  const words = {
    habits: 'Track my habits, one tick a day.',
    lisbon: 'Plan our trip to Lisbon, day by day.',
    spending: 'Make me a spending dashboard from this bank export.',
    more: 'Also show what I spend without rent.'
  }
  const env = {
    COVE_E2E_FAKE_WORKING: '1',
    FAKE_MAP: JSON.stringify([
      [words.habits, 'habits', 'Your habits are ready.'],
      [words.lisbon, 'lisbon', 'Your trip is ready.'],
      [words.spending, 'spending', 'Your dashboard is ready. It’s in your sidebar under Apps, as **Spending**.'],
      [words.more, 'spendingb', 'Added it next to Left over: **€3,212** since September.']
    ])
  }
  let { app, page } = await r.launch(env)
  const names: [string, string, string, string][] = [
    ['habits', 'Habits', 'check', 'green'],
    ['lisbon', 'Lisbon trip', 'plane', 'blue'],
    ['spending', 'Spending', 'chart', 'graphite']
  ]
  const ids: string[] = []
  for (const [p, name] of names) {
    const m = await page.evaluate((b) => window.cove.userApps.make(b), words[p as keyof typeof words])
    ids.push(m!.id)
    await page.evaluate(([id, n]) => window.cove.userApps.rename(id, n), [m!.id, name])
    await page.waitForTimeout(6000)
  }
  // One change, so there is one to undo.
  const composer = page.locator('textarea.easy-input:visible').first()
  writeFileSync(join(r.pages, 'spendingb.html'), execFileSync('cat', [PAGE!], { encoding: 'utf8' }) + '\n')
  await composer.fill(words.more)
  await composer.press('Enter')
  await page.waitForTimeout(5000)
  await app.close()
  names.forEach(([, , icon, color], i) => db(`update user_apps set icon='${icon}', color='${color}', position=${(i + 1) % 3} where id='${ids[i]}'`))
  ;({ app, page } = await r.launch(env))
  // A page capture has neither the sidebar's vibrancy nor the window's own buttons: drawn in.
  const dress = (d: boolean): Promise<void> =>
    page.evaluate((d) => {
      const el = document.createElement('div')
      el.innerHTML =
        `<style>.sidebar,body{background:${d ? '#26272e' : '#ececef'}!important}</style>` +
        ['#ff5f57', '#febc2e', '#28c840']
          .map((c, i) => `<i style="position:fixed;z-index:8999;left:${18 + i * 20}px;top:19px;width:12px;height:12px;border-radius:50%;background:${c}"></i>`)
          .join('')
      document.body.appendChild(el)
    }, d)
  try {
    for (const t of ['light', 'dark'] as const) {
      await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), t)
      await page.evaluate((t) => localStorage.setItem('cove.theme', t), t)
      await page.reload()
      await page.waitForSelector('.sidebar')
      await dress(t === 'dark')
      await page.waitForTimeout(2500)
      const main = page.getByTestId('sidebar-conductor-row').filter({ hasText: 'superagent' }).first()
      if (await main.count()) await main.locator('.sidebar-conductor-name').click()
      await page.waitForTimeout(5000)
      await shoot(app, page, null, join(SHOTS!, `1-sidebar-${t}.png`))
      await page.getByTestId('get-apps').click()
      await page.getByTestId('make-own').click()
      await page.getByTestId('new-app-sheet').locator('textarea').fill('Keep a list of what’s in the freezer, with dates, and tell me what to use up first.')
      await page.waitForTimeout(500)
      await shoot(app, page, null, join(SHOTS!, `2-new-app-${t}.png`))
      await page.getByRole('button', { name: 'Cancel' }).click()
      await page.locator(`.uapp-row[data-app-id="${ids[2]}"]`).click()
      await page.waitForTimeout(4000)
      // The app follows Superagent's own light or dark, not only the Mac's.
      expect(await inApp(app, ids[2], `matchMedia('(prefers-color-scheme: dark)').matches`)).toBe(t === 'dark')
      await shoot(app, page, ids[2], join(SHOTS!, `3-app-open-${t}.png`))
    }
  } finally {
    await app.close()
  }
})
