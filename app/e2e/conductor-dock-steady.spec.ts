import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * The opened agent's chat never blanks (2026-11-30, beta.83: "the flashing is coming back again",
 * gone after a restart). Every Conductor desk the app keeps mounted in the background keeps its
 * opened agent's inspector, and that inspector's 500 ms check cleared the store's dock whoever it
 * belonged to: with an agent opened in a second project, the agent on screen lost its chat every
 * 500 ms for a frame or two. Two projects with Conductors, an agent opened in each; then the docked
 * chat on screen is sampled every frame for 3 s and must never go.
 */
test('an agent opened in another project never blanks the one on screen', async () => {
  test.setTimeout(120_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-dock-data-'))
  const a = mkdtempSync(join(tmpdir(), 'cove-dock-a-'))
  const b = mkdtempSync(join(tmpdir(), 'cove-dock-b-'))
  for (const d of [a, b]) writeFileSync(join(d, 'README.md'), '# demo\n')
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: { ...process.env, COVE_USER_DATA: data, COVE_E2E_PROJECT: a, NODE_ENV: 'production' }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.evaluate(async (pathB) => {
      const tree = await window.cove.storeTree()
      await window.cove.createWorkspace(tree[0].id, 'second-project', pathB)
      const all = (await window.cove.storeTree()).flatMap((g) => g.workspaces)
      for (const w of all) {
        const ids: string[] = []
        for (const title of ['Header polish', 'Strip spec', 'Scroll fix']) {
          const id = await window.cove.chatCreate(w.id)
          await window.cove.chatUpdate(id, { title: `${title} (${w.name})` })
          ids.push(id)
        }
        await window.cove.conductorEnable(w.id, ids)
      }
    }, b)
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 20_000 })
    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows).toHaveCount(2, { timeout: 20_000 })
    const openAgentIn = async (name: string): Promise<void> => {
      await rows.filter({ hasText: name }).first().locator('.sidebar-conductor-name').click()
      const panel = page.locator('[data-testid=conductor-panel]:visible')
      await expect(panel.locator('.cr').first()).toBeVisible({ timeout: 15_000 })
      await panel.locator('.cr .cr-open').first().click()
      await expect(page.locator('[data-testid=conductor-inspector]:visible')).toHaveCount(1)
      await expect(page.locator('.workspace-view.docked:visible')).toHaveCount(1, { timeout: 10_000 })
      await page.waitForTimeout(800)
    }
    await openAgentIn('second-project')
    await openAgentIn('e2e-project')
    // The other project's inspector is still mounted in the background: that is the scenario.
    expect(await page.locator('[data-testid=conductor-inspector]').count()).toBeGreaterThanOrEqual(2)

    const gaps = await page.evaluate(
      () =>
        new Promise<string[]>((done) => {
          const out: string[] = []
          const t0 = performance.now()
          const tick = (): void => {
            const d = document.querySelector('.workspace-view.docked')
            if (!d || d.getClientRects().length === 0) out.push(`${Math.round(performance.now() - t0)} ms`)
            if (performance.now() - t0 < 3000) requestAnimationFrame(tick)
            else done(out)
          }
          tick()
        })
    )
    expect(gaps).toEqual([])
  } finally {
    await app.close().catch(() => undefined)
    for (const d of [data, a, b]) rmSync(d, { recursive: true, force: true })
  }
})
