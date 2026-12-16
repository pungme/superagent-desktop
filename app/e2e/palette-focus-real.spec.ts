import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { execFileSync } from 'child_process'
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync, chmodSync } from 'fs'
import { tmpdir } from 'os'

/**
 * ⌘K must always leave the search field ready to type (2026-12-16, "sometimes i do cmd k and the
 * cursor is not ready to type"), on a CLONE of the person's real stores (COVE_PERF_DATA). From a
 * focused browser pane (a native view that owns the OS keyboard focus), the terminal, a chat
 * composer, Settings and right after a workspace switch: open the palette, check the shell page
 * owns the OS focus and the field is the focused element, type, and the text lands in it.
 * PALETTE_FOCUS_SHOTS=<folder> saves a picture per state, light and dark.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.PALETTE_FOCUS_SHOTS
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const ROUNDS = Number(process.env.PALETTE_FOCUS_ROUNDS ?? 5)
const FAKE = `#!${process.execPath}
const a = process.argv.slice(2)
if (a[0] === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (a[0] === 'auth' && a[1] === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`
test.skip(!DATA, 'set COVE_PERF_DATA')

test('real data: ⌘K always has a field ready to type', async () => {
  test.setTimeout(600_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-pf-'))
  const data = join(tmp, 'data')
  mkdirSync(data)
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  writeFileSync(join(tmp, 'claude'), FAKE)
  chmodSync(join(tmp, 'claude'), 0o755)
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'),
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
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { state: 'attached', timeout: 90_000 })
    await page.waitForTimeout(3000)
    if (!(await page.locator('.sidebar').isVisible())) {
      console.log('sidebar hidden; classes:', await page.evaluate(() => document.documentElement.className + ' | ' + document.body.className))
      await page.evaluate(() => {
        localStorage.setItem('cove.sidebarCollapsed', '0')
        window.dispatchEvent(new CustomEvent('cove:toggle-sidebar'))
      })
      await page.waitForTimeout(800)
    }

    const theme = (dark: boolean): Promise<void> =>
      page.evaluate((d) => {
        document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light')
        window.cove.setTheme?.(d ? 'dark' : 'light')
      }, dark)
    const shoot = async (name: string): Promise<void> => {
      if (!OUT) return
      mkdirSync(OUT, { recursive: true })
      for (const dark of [false, true]) {
        await theme(dark)
        await page.waitForTimeout(300)
        await page.screenshot({ path: join(OUT, `${name}-${dark ? 'dark' : 'light'}.png`) })
      }
      await theme(false)
    }
    /** A quiet run's window is hidden, so isFocused() is never true: count the shell's own
     *  focus() calls (what hands the OS keyboard focus back from a native view) instead. */
    await app.evaluate(({ BrowserWindow }) => {
      const wc = BrowserWindow.getAllWindows()[0].webContents
      const g = process as unknown as { __shellFocus: number }
      g.__shellFocus = 0
      const orig = wc.focus.bind(wc)
      wc.focus = () => {
        g.__shellFocus++
        orig()
      }
    })
    const shellFocusCalls = (): Promise<number> =>
      app.evaluate(() => Number((process as unknown as { __shellFocus?: number }).__shellFocus ?? -1))
    /** Hand the OS keyboard focus to a native view (the browser pane's page). */
    const focusNativeView = (): Promise<number> =>
      app.evaluate(({ BrowserWindow, webContents }) => {
        const shell = BrowserWindow.getAllWindows()[0].webContents
        const views = webContents
          .getAllWebContents()
          .filter((w) => w.id !== shell.id && !w.isDestroyed() && w.getURL().startsWith('http'))
        views.forEach((v) => v.focus())
        return views.length
      })

    let opens = 0
    const counts: Record<string, number> = {}
    const cmdK = async (state: string, shotName?: string): Promise<void> => {
      const before = await shellFocusCalls()
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.webContents.send('menu:command-palette')
      })
      await page.waitForSelector('.cmdk-panel', { timeout: 5_000 })
      const input = page.locator('.cmdk-input')
      // Typing straight away must land in the field.
      await page.keyboard.type('zq', { delay: 5 })
      await expect(input).toBeFocused()
      await expect(input).toHaveValue('zq')
      expect(await shellFocusCalls(), `${state}: the shell was handed the OS focus`).toBeGreaterThan(before)
      if (shotName) await shoot(shotName)
      await page.waitForTimeout(1100) // and it stays: nothing takes it back later
      await expect(input).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(page.locator('.cmdk-panel')).toHaveCount(0)
      opens++
      counts[state] = (counts[state] ?? 0) + 1
    }

    // A project with a chat open.
    await page.locator('.sidebar-item').first().click()
    await page.waitForSelector('.workspace-toolbar', { timeout: 15_000 })

    // 1. chat composer focused
    for (let i = 0; i < ROUNDS; i++) {
      const c = page.locator('textarea.easy-input:visible').first()
      if (await c.count()) await c.focus()
      await cmdK('composer', i === 0 ? 'composer' : undefined)
    }

    // 2. terminal focused
    await page.locator('.tile-term-btn:visible').first().click()
    await expect(page.getByTestId('terminal-pane')).toBeVisible({ timeout: 15_000 })
    await page.waitForTimeout(1500)
    for (let i = 0; i < ROUNDS; i++) {
      const ok = await page.evaluate(() => {
        const t = document.querySelector<HTMLTextAreaElement>('[data-testid=terminal-pane] .xterm-helper-textarea')
        t?.focus()
        return document.activeElement === t && !!t
      })
      if (i === 0) console.log('terminal textarea focused:', ok)
      expect(ok, 'terminal has focus before ⌘K').toBe(true)
      await cmdK('terminal', i === 0 ? 'terminal' : undefined)
    }
    await page.locator('.tile-term-btn:visible').first().click()

    // 3. browser pane: a real page whose native view owns the OS focus
    const browserBtn = page.locator('.workspace-toolbar:visible .toolbar-btn:has-text("Browser")')
    await browserBtn.click()
    await expect(page.locator('.browser-address:visible')).toBeVisible({ timeout: 15_000 })
    await page.locator('.browser-address:visible').fill('https://example.com')
    await page.keyboard.press('Enter')
    await page.waitForTimeout(4000)
    for (let i = 0; i < ROUNDS; i++) {
      const n = await focusNativeView()
      await page.waitForTimeout(150)
      if (i === 0)
        console.log('native views focused:', n, )
      await cmdK('browser pane', i === 0 ? 'browser' : undefined)
    }
    await browserBtn.click()

    // 4. Settings
    for (let i = 0; i < ROUNDS; i++) {
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('cove:open-settings')))
      await page.waitForTimeout(500)
      await cmdK('settings', i === 0 ? 'settings' : undefined)
      await page.keyboard.press('Escape')
      await page.waitForTimeout(300)
    }

    // 5. right after a workspace switch
    const switcher = page.locator('[data-testid=workspace-switcher]')
    for (let i = 0; i < ROUNDS; i++) {
      await switcher.click()
      await page.waitForTimeout(200)
      const other = page.locator('[role=menuitem], [role=option]').nth(i % 2)
      if (await other.count()) await other.click()
      else await page.keyboard.press('Escape')
      await cmdK('after workspace switch', i === 0 ? 'switch' : undefined)
    }
    console.log(`PALETTE OPENS ${opens}`, JSON.stringify(counts))
  } finally {
    await app.close()
  }
})
