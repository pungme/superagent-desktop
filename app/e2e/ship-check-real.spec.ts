import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { webSample } from './_ship-samples'
import { rig } from './_user-apps'

/**
 * Ship check's first screen over a copy of the person's own store: as many projects, chats and apps as they
 * have, their folders swapped for made-up ones and every name covered, with a stand-in agent.
 *   COVE_PERF_DATA=<data_copy> SHIP_SHOTS=<folder> npx playwright test e2e/ship-check-real.spec.ts
 */
const DATA = process.env.COVE_PERF_DATA
const SHOTS = process.env.SHIP_SHOTS
test.skip(!DATA || !SHOTS, 'needs data_copy and SHIP_SHOTS')

for (const theme of ['light', 'dark'] as const)
  test(`many projects: tiles fill in, one press starts one check, ${theme}`, async () => {
    test.setTimeout(150_000)
    const r = rig()
    for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(DATA!, f), join(r.data, f)])
    const sql = (q: string): string => execFileSync('/usr/bin/sqlite3', [join(r.data, 'cove.db'), q], { encoding: 'utf8' }).trim()
    const ids = sql("SELECT id FROM workspaces WHERE kind != 'browser' AND id != '__desktop_chat__' ORDER BY position").split('\n')
    const names = ['Corner Cafe', 'Tea timer', 'Recipe box', 'A very long project name that nobody shortened', 'Garden plan', 'Bike log']
    for (const [i, id] of ids.entries()) {
      const dir = join(r.tmp, 'projects', `p${i}`)
      if (i < 8) webSample(dir, false)
      else mkdirSync(dir, { recursive: true })
      sql(`UPDATE workspaces SET path='${dir}', name='${names[i] ?? `Project ${i + 1}`}' WHERE id='${id}'`)
    }
    sql(`UPDATE kv SET value='default' WHERE key='space.active'; UPDATE kv SET value='claude' WHERE key='cove.provider'; UPDATE chats SET provider='claude', title='A chat', cwd=CASE WHEN cwd IS NULL THEN NULL ELSE '${join(r.tmp, 'proj')}' END; UPDATE workspaces SET name='Page', browserUrl='https://example.com/' WHERE kind='browser';`)
    const { app, page } = await r.launch({ FAKE_MS: '20000' })
    try {
      await page.evaluate((t) => localStorage.setItem('cove.theme', t), theme)
      await page.reload()
      await page.waitForSelector('.sidebar', { timeout: 60_000 })
      const before = readFileSync(r.log, 'utf8').split('\n').filter((l) => l.includes('Check this')).length
      const id = (await page.evaluate(() => window.cove.userApps.addOurs('ship-check', false)))!.id
      await page.evaluate((id) => localStorage.setItem(`appSolo:${id}`, '1'), id)
      const t0 = Date.now()
      await page.evaluate((id) => window.cove.userApps.open(id), id)
      const tiles = page.getByRole('group', { name: 'Start with a project' }).getByRole('button')
      await expect(tiles.first()).toBeVisible({ timeout: 30_000 })
      const shown = await tiles.count()
      await expect.poll(async () => (await tiles.locator('small').allInnerTexts()).filter((x) => !x.trim()).length, { timeout: 20_000 }).toBe(0)
      console.log(`${theme}: ${ids.length} projects, ${shown} buttons, all lines after ${Date.now() - t0} ms: ${(await tiles.locator('small').allInnerTexts()).join(' / ')}`)
      const first = page.getByTestId('app-first')
      // Only the app itself: the sidebar beside it is the person's.
      const shot = async (what: string): Promise<void> => {
        await page.waitForTimeout(500)
        await first.screenshot({ path: join(SHOTS!, `real-${what}-${theme}.png`) })
      }
      await shot('start')
      expect(await first.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0)
      const more = tiles.filter({ hasText: /more…$/ })
      if (await more.count()) {
        await more.click()
        await shot('all')
      }
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(800, 800))
      await shot('narrow')
      expect(await first.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0)
      const one = tiles.filter({ hasText: 'since 1.2.0' }).first()
      await one.dblclick()
      const jobs = (): number => readFileSync(r.log, 'utf8').split('\n').filter((l) => l.includes('Check this project')).length
      await expect.poll(jobs, { timeout: 30_000 }).toBe(before + 1)
      await page.waitForTimeout(1500)
      // Pressed twice is one check.
      expect(jobs()).toBe(before + 1)
      writeFileSync(join(SHOTS!, 'real-counts.txt'), sql("SELECT (SELECT count(*) FROM chats) || ' chats, ' || (SELECT count(*) FROM workspaces) || ' projects'"))
    } finally {
      await app.close()
    }
  })
