import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * A spec that needs a window that draws shows one for real (e2e/perf). The person must never see it,
 * however faint: at 2 % it was a ghost of another Conductor over their own chat. This one asks for
 * 0.1 %, which nobody can see either, so that a failure puts nothing on the screen.
 */
test('a window a quiet run shows is never seen, and still draws', async () => {
  const app = await electron.launch({
    args: [
      join(process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out'), 'main', 'index.js'),
      '--use-mock-keychain',
      '--password-store=basic'
    ],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: mkdtempSync(join(tmpdir(), 'cove-unseen-')),
      HOME: mkdtempSync(join(tmpdir(), 'cove-unseen-home-')),
      NODE_ENV: 'production'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    const id = await app.evaluate(({ BrowserWindow, BaseWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => !x.isAlwaysOnTop())!
      w.setSize(1440, 900)
      w.setOpacity(0.001)
      w.setAlwaysOnTop(true, 'floating')
      BaseWindow.prototype.showInactive.call(w)
      // Asked for again once it is up.
      w.setOpacity(0.001)
      return w.id
    })
    await page.waitForTimeout(500)
    expect(
      await app.evaluate(({ BrowserWindow }, n) => {
        const w = BrowserWindow.fromId(n)!
        return { shown: w.isVisible(), opacity: w.getOpacity() }
      }, id)
    ).toEqual({ shown: true, opacity: 0 })
    // It draws: the page counts as on screen, and an animation gets its frames from the compositor.
    const drawn = await page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          let n = 0
          const end = performance.now() + 1000
          const tick = (): void => {
            n++
            if (performance.now() < end) requestAnimationFrame(tick)
            else resolve(n)
          }
          requestAnimationFrame(tick)
        })
    )
    expect(await page.evaluate(() => document.visibilityState)).toBe('visible')
    expect(drawn, 'frames in one second').toBeGreaterThan(20)
  } finally {
    await app.close()
  }
})
