import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

/** A picture opened from a message closes on Esc, as it does on a click. */
test('Esc closes an enlarged picture', async () => {
  const data = mkdtempSync(join(tmpdir(), 'cove-lb-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-lb-proj-'))
  writeFileSync(join(proj, 'README.md'), '# e2e project\n')
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: { ...process.env, COVE_USER_DATA: data, COVE_E2E_PROJECT: proj, NODE_ENV: 'production' }
  })
  try {
    const window = await app.firstWindow()
    await window.waitForLoadState('domcontentloaded')
    await window.evaluate(() => localStorage.setItem('cove.onboarded', '1'))
    await window.reload()
    await window.waitForSelector('.sidebar', { timeout: 20_000 })
    await window.evaluate(async (png) => {
      const tree = await window.cove.storeTree()
      const wsId = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!.id
      const chatId = await window.cove.chatCreate(wsId)
      window.cove.chatSave(
        chatId,
        JSON.stringify([
          { kind: 'msg', msg: { id: 'u1', role: 'user', text: 'look at this', images: [png] } }
        ])
      )
    }, PNG)
    await window.reload()
    await window.waitForSelector('.sidebar', { timeout: 20_000 })
    await window.click('.sidebar-item:has-text("e2e-project")')

    const thumb = window.locator('.easy-msg-images img:visible').first()
    await expect(thumb).toBeVisible({ timeout: 15_000 })
    await thumb.click()
    await expect(window.locator('.easy-lightbox')).toBeVisible()
    await window.keyboard.press('Escape')
    await expect(window.locator('.easy-lightbox')).toHaveCount(0)
    // And a click still does.
    await thumb.click()
    await window.locator('.easy-lightbox').click()
    await expect(window.locator('.easy-lightbox')).toHaveCount(0)
  } finally {
    await app.close()
    for (const dir of [data, proj]) rmSync(dir, { recursive: true, force: true })
  }
})

/**
 * The ✕ and Download sit at the top of the window, under the toolbars' drag strips. macOS
 * hit-tests those strips before the page, whatever is drawn over them, so without
 * `-webkit-app-region: no-drag` on the overlay a click there moved the window and the picture
 * stayed open ("close button here doesnt work", 2026-12-14). Playwright's mouse goes to the page
 * through CDP and skips that native hit test, so the spec also rebuilds the window's drag region
 * the way Chromium hands it to Electron (document order: drag adds, no-drag subtracts) and checks
 * that the buttons are outside it. Then a real mouse click at the ✕'s position closes it.
 */
test('the ✕ at the top of an enlarged picture closes it', async () => {
  const data = mkdtempSync(join(tmpdir(), 'cove-lb-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-lb-proj-'))
  writeFileSync(join(proj, 'README.md'), '# e2e project\n')
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: { ...process.env, COVE_USER_DATA: data, COVE_E2E_PROJECT: proj, NODE_ENV: 'production' }
  })
  try {
    const window = await app.firstWindow()
    await window.setViewportSize({ width: 1440, height: 900 })
    await window.waitForLoadState('domcontentloaded')
    // As on the person's Mac: no first-run line above the toolbar, so the toolbar's drag strip
    // is the window's top edge, right where the ✕ sits.
    await window.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await window.reload()
    await window.waitForSelector('.sidebar', { timeout: 20_000 })
    await window.evaluate(async (png) => {
      const tree = await window.cove.storeTree()
      const wsId = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!.id
      const chatId = await window.cove.chatCreate(wsId)
      window.cove.chatSave(
        chatId,
        JSON.stringify([
          { kind: 'msg', msg: { id: 'u1', role: 'user', text: 'look at this', images: [png] } }
        ])
      )
    }, PNG)
    await window.reload()
    await window.waitForSelector('.sidebar', { timeout: 20_000 })
    await window.click('.sidebar-item:has-text("e2e-project")')

    const thumb = window.locator('.easy-msg-images img:visible').first()
    await expect(thumb).toBeVisible({ timeout: 15_000 })
    const box = window.locator('.easy-lightbox')
    const close = window.locator('.easy-lightbox-btn[aria-label="Close"]')

    // Is the middle of an element a window drag? Drag regions in document order, no-drag cut out.
    // `under`: a drag strip lies under that point at all (before anything is cut out of it).
    const inDrag = (sel: string): Promise<{ under: boolean; hit: boolean }> =>
      window.evaluate((s) => {
        const target = document.querySelector(s)!.getBoundingClientRect()
        const x = target.left + target.width / 2
        const y = target.top + target.height / 2
        let hit = false
        let under = false
        for (const el of document.querySelectorAll('*')) {
          const cs = getComputedStyle(el)
          const region =
            cs.getPropertyValue('-webkit-app-region') || cs.getPropertyValue('app-region')
          if (region !== 'drag' && region !== 'no-drag') continue
          if (cs.visibility === 'hidden' || cs.display === 'none') continue
          for (const r of el.getClientRects()) {
            if (!r.width || !r.height) continue
            if (x >= r.left && x < r.right && y >= r.top && y < r.bottom) {
              if (region === 'drag') under = true
              hit = region === 'drag'
            }
          }
        }
        return { under, hit }
      }, sel)

    await thumb.click()
    await expect(box).toBeVisible()
    await expect(close).toBeVisible()
    const closeAt = await inDrag('.easy-lightbox-btn[aria-label="Close"]')
    // The ✕ sits in the top strip, over the toolbar's drag region (else this proves nothing)…
    expect(closeAt.under, 'no drag strip under the ✕: the layout changed').toBe(true)
    // …and neither button is a window drag.
    expect(closeAt.hit, 'the ✕ is inside a window drag region').toBe(false)
    expect((await inDrag('.easy-lightbox-bar .easy-lightbox-btn:not(.icon)')).hit).toBe(false)
    // The file name starts clear of the traffic lights (x18, y18, ~58px wide).
    const caption = window.locator('.easy-lightbox-caption')
    if (process.platform === 'darwin' && (await caption.count())) {
      expect((await caption.boundingBox())!.x).toBeGreaterThanOrEqual(80)
    }

    // A real mouse click at the ✕'s position (not a DOM click).
    const r = (await close.boundingBox())!
    await window.mouse.click(r.x + r.width / 2, r.y + r.height / 2)
    await expect(box).toHaveCount(0)

    if (process.env.LB_SHOTS) {
      for (const theme of ['dark', 'light'] as const) {
        await window.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
        await thumb.click()
        await expect(box).toBeVisible()
        await window.waitForTimeout(300)
        await window.screenshot({ path: join(process.env.LB_SHOTS, `lightbox-${theme}.png`) })
        await window.keyboard.press('Escape')
        await expect(box).toHaveCount(0)
      }
    }

    // Esc closes it, and so does a click on the backdrop up top, under the drag strips too.
    await thumb.click()
    await expect(box).toBeVisible()
    await window.keyboard.press('Escape')
    await expect(box).toHaveCount(0)
    await thumb.click()
    await expect(box).toBeVisible()
    await window.mouse.click(400, 20)
    await expect(box).toHaveCount(0)
  } finally {
    await app.close()
    for (const dir of [data, proj]) rmSync(dir, { recursive: true, force: true })
  }
})
