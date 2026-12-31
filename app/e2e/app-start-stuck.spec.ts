import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { begin } from './_app-start'
import { inApp, rig } from './_user-apps'

/** A page that hangs before it takes in what a start handed to it: opened anew by itself, and else said so (`seeTaken`). */
for (const heals of [true, false])
  test(`a page that never takes its start in: ${heals ? 'opened anew, and it goes on' : 'the pane says so, with a button'}`, async () => {
    test.setTimeout(120_000)
    const t = await begin('ship-check', [{ when: 'Check this app', steps: [], last: 1000, say: 'x' }])
    try {
      const file = join(t.r.data, 'apps', t.id, 'files', 'index.html')
      const good = readFileSync(file, 'utf8')
      writeFileSync(file, '<!doctype html><title>stuck</title><p id="stuck">Stuck</p>')
      expect(await t.page.evaluate((id) => window.cove.userApps.start(id, { words: 'http://127.0.0.1:9/' } as never), t.id)).toEqual({ ok: true })
      await expect.poll(() => inApp(t.run.app, t.id, 'document.title'), { timeout: 15_000 }).toBe('stuck')
      if (heals) writeFileSync(file, good)
      const again = t.page.getByRole('button', { name: 'Open it again' })
      if (!heals) {
        await expect(again).toBeVisible({ timeout: 40_000 })
        writeFileSync(file, good)
        await again.click()
      }
      const checks = (): unknown => {
        try {
          return JSON.parse(JSON.parse(readFileSync(join(t.r.data, 'apps', t.id, 'data.json'), 'utf8'))['d:checks']).length
        } catch {
          return 0
        }
      }
      await expect.poll(checks, { timeout: 30_000 }).toBe(1)
      await expect(again).toHaveCount(0)
    } finally {
      await t.close()
    }
  })

/** One id in 270 was digits alone, which is no address: the page stayed blank for ever, and a check never came. */
test('an app made with an id of digits alone opens', async () => {
  test.setTimeout(120_000)
  const r = rig()
  const first = await r.launch()
  const id = (await first.page.evaluate(() => window.cove.userApps.addOurs('ship-check', false)))!.id
  await first.app.close()
  // The test's own throwaway store, with the app closed.
  const n = '607425359016'
  execFileSync('/usr/bin/sqlite3', [join(r.data, 'cove.db'), `UPDATE user_apps SET id = '${n}' WHERE id = '${id}'`])
  renameSync(join(r.data, 'apps', id), join(r.data, 'apps', n))
  symlinkSync(join(r.data, 'apps', n), join(r.data, 'apps', id)) // Its conversation still works in the old folder.
  const plan = join(r.tmp, 'plan.json')
  writeFileSync(plan, JSON.stringify([{ when: 'Check this app', steps: [], last: 1000, say: 'x' }]))
  const { app, page } = await r.launch({ FAKE_PLAN: plan })
  try {
    await page.evaluate((id) => localStorage.setItem(`appSolo:${id}`, '1'), n)
    await page.evaluate((id) => window.cove.userApps.open(id), n)
    await expect(page.getByTestId('app-first')).toBeVisible({ timeout: 30_000 })
    expect(await page.evaluate((id) => window.cove.userApps.start(id, { words: 'http://127.0.0.1:9/' } as never), n)).toEqual({ ok: true })
    await expect.poll(() => app.evaluate(({ webContents }) => webContents.getAllWebContents().map((w) => w.getURL()).join(' ')), { timeout: 15_000 }).toContain(`sa-app://n${n}/index.html`)
    await expect.poll(() => readFileSync(join(r.data, 'apps', n, 'data.json'), 'utf8').includes('d:checks'), { timeout: 15_000 }).toBe(true)
  } finally {
    await app.close()
  }
})
