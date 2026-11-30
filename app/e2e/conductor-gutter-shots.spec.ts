import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'fs'
import { tmpdir } from 'os'

/**
 * Pictures of the Conductor gutter at wide / medium / narrow windows, light and dark, 3 and 17
 * agents, and with To-dos open (the narrow list). Runs only with SHOT=<folder>.
 */
test.skip(!process.env.SHOT, 'SHOT=<folder> saves the pictures')

for (const count of [3, 17]) {
  test(`gutter pictures with ${count} agents`, async () => {
    test.setTimeout(120_000)
    const out = process.env.SHOT!
    mkdirSync(out, { recursive: true })
    const data = mkdtempSync(join(tmpdir(), 'cove-gutter-data-'))
    const proj = mkdtempSync(join(tmpdir(), 'cove-gutter-proj-'))
    writeFileSync(join(proj, 'README.md'), '# gutter\n')
    const app = await electron.launch({
      args: [join(__dirname, '..', 'out', 'main', 'index.js')],
      env: { ...process.env, COVE_USER_DATA: data, COVE_E2E_PROJECT: proj, NODE_ENV: 'production' }
    })
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await page.evaluate(() => {
        localStorage.setItem('cove.onboarded', '1')
        localStorage.setItem('cove.connectionsOffered', '1')
      })
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.reload()
      await page.waitForSelector('.sidebar', { timeout: 20_000 })
      await page.evaluate(async (n) => {
        const tree = await window.cove.storeTree()
        const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === 'e2e-project')!
        const titles = [
          'WD-412 Campaign list crash',
          'Pricing page',
          'WD-404 Downpayment flow with a very long title that keeps going on and on'
        ]
        const ids: string[] = []
        for (let i = 0; i < n; i++) {
          const id = await window.cove.chatCreate(w.id)
          await window.cove.chatUpdate(id, { title: titles[i] ?? `Agent number ${i}` })
          ids.push(id)
        }
        await window.cove.conductorEnable(w.id, ids)
      }, count)
      await page.reload()
      await page.waitForSelector('.sidebar')
      await page.getByTestId('sidebar-conductor-row').locator('.sidebar-conductor-name').click()
      await expect(page.getByTestId('conductor-split-handle')).toBeVisible({ timeout: 15_000 })
      const sizes: [string, number, number][] = [
        ['wide', 1440, 900],
        ['medium', 1100, 760],
        ['narrow', 820, 700]
      ]
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
        for (const [name, w, h] of sizes) {
          await page.setViewportSize({ width: w, height: h })
          await page.waitForTimeout(450)
          await page.screenshot({ path: join(out, `gutter-${count}-${name}-${theme}.png`) })
        }
      }
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.getByRole('button', { name: 'Todo' }).click()
      await expect(page.locator('.cd-tree.compact')).toBeVisible()
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
        await page.waitForTimeout(500)
        await page.screenshot({ path: join(out, `gutter-${count}-todos-${theme}.png`) })
      }
    } finally {
      await app.close()
      for (const d of [data, proj]) rmSync(d, { recursive: true, force: true })
    }
  })
}
