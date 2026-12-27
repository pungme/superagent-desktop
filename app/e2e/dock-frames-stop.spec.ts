import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * An agent opened while the window draws no frames (behind another app): its chat ends up on its
 * card once the window is back. It stayed at the slide's first place, 28 px to the right, for good.
 */
test('an opened agent sits on its card after the frames stopped during the slide', async () => {
  const data = mkdtempSync(join(tmpdir(), 'cove-dock-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-dock-proj-'))
  writeFileSync(join(proj, 'README.md'), '# dock\n')
  const app = await electron.launch({
    args: [
      join(__dirname, '..', 'out', 'main', 'index.js'),
      '--use-mock-keychain',
      '--password-store=basic'
    ],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_PROJECT: proj,
      NODE_ENV: 'production'
    }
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
    await page.evaluate(async () => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === 'e2e-project')!
      const id = await window.cove.chatCreate(w.id)
      await window.cove.conductorEnable(w.id, [id])
    })
    await page.getByTestId('sidebar-conductor-row').locator('.sidebar-conductor-name').click()
    const card = page.getByTestId('conductor-session').filter({ visible: true }).first()
    await expect(card).toBeVisible()
    const away = (on: boolean): Promise<void> =>
      page.evaluate((stop) => {
        const w = window as unknown as { __raf?: typeof requestAnimationFrame }
        if (stop) {
          w.__raf = window.requestAnimationFrame
          window.requestAnimationFrame = () => 1
          Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
        } else {
          window.requestAnimationFrame = w.__raf!
          delete (document as unknown as { hidden?: boolean }).hidden
        }
        document.dispatchEvent(new Event('visibilitychange'))
      }, on)
    const beside = (): Promise<number> =>
      page.evaluate(() => {
        const left = (s: string): number =>
          [...document.querySelectorAll(s)]
            .filter((e) => e.getClientRects().length)
            .at(-1)!
            .getBoundingClientRect().left
        return Math.abs(
          left('.cd-view:not(.cd-out) .oa-card') - left('[data-testid=agent-docked-chat]')
        )
      })
    // Twice: the second time the chat is already mounted, which is when it stayed.
    for (const time of [1, 2]) {
      await away(true)
      await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('[data-testid=conductor-session] .cr-open')]
          .find((e) => e.getClientRects().length)!
          .click()
      )
      await expect(page.getByTestId('agent-docked-chat')).toBeVisible()
      await page.waitForTimeout(800)
      await away(false)
      await expect.poll(beside, { timeout: 3000, message: `opened ${time}` }).toBeLessThan(1)
      await page.locator('.cd-view:not(.cd-out)').getByTestId('conductor-inspector-back').click()
      await expect(page.getByTestId('conductor-inspector')).toHaveCount(0)
    }
  } finally {
    await app.close()
    for (const d of [data, proj]) rmSync(d, { recursive: true, force: true })
  }
})
