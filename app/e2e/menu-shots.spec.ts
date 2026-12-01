import { test, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * Pictures of the menu bar's menus (Go, Chat, View, File, Edit, Help) as macOS draws them, light
 * and dark. Opt-in and NOT quiet: a native menu is only drawn on screen, so run it with
 * `COVE_E2E_QUIET=0 MENU_SHOTS=<folder> npx playwright test e2e/menu-shots.spec.ts`. The window
 * shows for about half a minute; each menu is popped up over it and the screen region captured.
 */
const OUT = process.env.MENU_SHOTS
test.skip(!OUT || process.env.COVE_E2E_QUIET === '1', 'set MENU_SHOTS and COVE_E2E_QUIET=0')

test('menu pictures, light and dark', async () => {
  test.setTimeout(120_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-menu-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-menu-proj-'))
  writeFileSync(join(proj, 'README.md'), '# menus\n')
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: { ...process.env, COVE_USER_DATA: data, COVE_E2E_PROJECT: proj, NODE_ENV: 'production' }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => localStorage.setItem('cove.onboarded', '1'))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 30_000 })
    mkdirSync(OUT!, { recursive: true })
    for (const theme of ['light', 'dark'] as const) {
      for (const name of ['Go', 'Chat', 'View', 'File', 'Edit', 'Help']) {
        const at = await app.evaluate(
          ({ BrowserWindow, Menu, nativeTheme, screen }, [label, t]) => {
            nativeTheme.themeSource = t as 'light' | 'dark'
            const win = BrowserWindow.getAllWindows()[0]
            win.setBounds({ x: 120, y: 120, width: 1100, height: 760 })
            win.show()
            const m = Menu.getApplicationMenu()!.items.find((i) => i.label === label)!.submenu!
            m.popup({ window: win, x: 40, y: 40 })
            const b = win.getBounds()
            const s = screen.getPrimaryDisplay().scaleFactor
            return { x: b.x + 30, y: b.y + 30, s }
          },
          [name, theme]
        )
        await page.waitForTimeout(1500)
        execFileSync('/usr/sbin/screencapture', [
          '-x',
          '-R',
          `${at.x},${at.y},460,560`,
          join(OUT!, `menu-${name.toLowerCase()}-${theme}.png`)
        ])
        await app.evaluate(({ Menu }, label) => {
          Menu.getApplicationMenu()!
            .items.find((i) => i.label === label)!
            .submenu!.closePopup()
        }, name)
        await page.waitForTimeout(900)
      }
    }
  } finally {
    await app.close()
    rmSync(data, { recursive: true, force: true })
    rmSync(proj, { recursive: true, force: true })
  }
})
