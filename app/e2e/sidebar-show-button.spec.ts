import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, mkdirSync, rmSync } from 'fs'
import { tmpdir } from 'os'

/**
 * The "⇥" button in the top bar (sidebar hidden) must open the sidebar. The project toolbar is a
 * window-drag region; once it shared the row with the arrow (4323d23a) it lay over the button and
 * the drag region swallowed the click. A Playwright click ignores drag regions, so this checks the
 * geometry: no drag-region element overlaps the button, then clicks it.
 */
test('the show-sidebar arrow is not under a drag region and opens the sidebar', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'cove-ssb-'))
  const projectDir = join(dataDir, 'proj')
  mkdirSync(projectDir)
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: { ...process.env, COVE_USER_DATA: dataDir, COVE_E2E_PROJECT: projectDir, NODE_ENV: 'production' }
  })
  try {
    const win = await app.firstWindow()
    await win.waitForLoadState('domcontentloaded')
    await win.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.sidebarCollapsed', '1')
    })
    await win.reload()
    const btn = win.locator('.sidebar-show')
    await expect(btn).toBeVisible()
    await win.waitForTimeout(400)
    const overlaps = await win.evaluate(() => {
      const b = document.querySelector('.sidebar-show')!.getBoundingClientRect()
      const bad: string[] = []
      for (const el of Array.from(document.querySelectorAll('*'))) {
        if (el.closest('.content-titlebar')) continue
        if (getComputedStyle(el).getPropertyValue('-webkit-app-region') !== 'drag') continue
        const r = el.getBoundingClientRect()
        if (r.width && r.height && r.left < b.right && r.right > b.left && r.top < b.bottom && r.bottom > b.top)
          bad.push(`${el.className} ${Math.round(r.left)}-${Math.round(r.right)}`)
      }
      return bad
    })
    expect(overlaps).toEqual([])
    if (process.env.SSB_SHOTS) {
      for (const scheme of ['light', 'dark'] as const) {
        await win.emulateMedia({ colorScheme: scheme })
        await win.waitForTimeout(300)
        await win.screenshot({ path: join(process.env.SSB_SHOTS, `after-${scheme}.png`), clip: { x: 0, y: 0, width: 520, height: 90 } })
      }
    }
    await btn.click()
    await expect(win.locator('.app.sidebar-collapsed')).toHaveCount(0)
  } finally {
    await app.close()
    rmSync(dataDir, { recursive: true, force: true })
  }
})
