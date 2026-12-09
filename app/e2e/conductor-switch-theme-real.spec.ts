import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, chmodSync } from 'fs'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'

/**
 * Conductor → Conductor in the REAL app in each theme, on a clone (COVE_PERF_DATA). The theme is
 * chosen the way the person does it (Settings → Appearance), the app is quit and started again, and
 * only then are the Conductors switched: so any hidden, pre-warmed view mounts with the theme that
 * was saved. Reads <html data-theme> and every sidebar card's colour before and after each switch,
 * and saves 2x pictures to SWITCH_THEME_SHOTS=<folder>.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.SWITCH_THEME_SHOTS
test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and SWITCH_THEME_SHOTS')

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-w', model: 'claude-opus-5-5', tools: [] }) + '\\n')
process.stdin.on('data', () => {})
setInterval(() => {}, 1000)
`

const launch = (tmp: string, data: string): Promise<ElectronApplication> =>
  electron.launch({
    args: ['--force-device-scale-factor=2', join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'),
      COVE_E2E_FAKE_WORKING: '1',
      COVE_NO_GIT_FETCH: '1',
      NODE_ENV: 'production'
    }
  })

test('real app: switching Conductors in light and dark', async () => {
  test.setTimeout(600_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-theme-'))
  const data = join(tmp, 'data')
  execFileSync('cp', ['-cR', DATA!, data])
  writeFileSync(join(tmp, 'claude'), FAKE)
  chmodSync(join(tmp, 'claude'), 0o755)
  mkdirSync(OUT!, { recursive: true })
  try {
    for (const theme of ['light', 'dark'] as const) {
      // 1. Choose it in Settings, as the person would, then quit.
      let app = await launch(tmp, data)
      let page = await app.firstWindow()
      await page.waitForSelector('.sidebar', { timeout: 90_000 })
      await page.evaluate(() => {
        localStorage.setItem('cove.onboarded', '1')
        localStorage.setItem('cove.connectionsOffered', '1')
      })
      await page.click('.sidebar-settings[title="Settings"]')
      await page
        .locator('.mode-switch-btn', { hasText: theme === 'dark' ? 'Dark' : 'Light' })
        .click()
      await page.waitForTimeout(800)
      await app.close()
      // 2. Start again: the theme is what was saved, before anything is mounted.
      app = await launch(tmp, data)
      page = await app.firstWindow()
      await page.waitForSelector('.sidebar', { timeout: 90_000 })
      await app.evaluate(({ BrowserWindow }) => {
        const w = BrowserWindow.getAllWindows().find((x) => !x.isAlwaysOnTop())!
        w.setSize(1440, 900)
        w.webContents.setBackgroundThrottling(false)
      })
      const rows = page.locator('[data-testid=sidebar-conductor-row] .sidebar-conductor-name')
      await expect(rows.first()).toBeVisible({ timeout: 60_000 })
      // Let the idle warm-up mount the other Conductors hidden.
      await page.waitForTimeout(16_000)
      const look = (): Promise<{ attr: string | null; faces: string[]; ink: string }> =>
        page.evaluate(() => ({
          attr: document.documentElement.getAttribute('data-theme'),
          faces: [...document.querySelectorAll('[data-testid=sidebar-conductor-row]')].map(
            (r) => getComputedStyle(r).backgroundColor
          ),
          ink: getComputedStyle(document.querySelector('.sidebar-conductor-name')!).color
        }))
      const n = Math.min(await rows.count(), 3)
      for (let i = 0; i < n; i++) {
        await rows.nth(i).click()
        await page.waitForTimeout(900)
        const l = await look()
        console.log('THEME', theme, 'conductor', i + 1, JSON.stringify(l))
        expect(l.attr).toBe(theme)
        // Dark: no card face may be opaque white; light: none may be near-black.
        for (const f of l.faces) {
          const m = f.match(/[\d.]+/g)!.map(Number)
          const [r, g, b, a = 1] = m
          if (theme === 'dark') expect(a < 0.3 || (r < 120 && g < 120 && b < 120), f).toBe(true)
          else expect(r > 120 || a < 0.3, f).toBe(true)
        }
        // The sidebar is see-through to the Mac's own vibrancy, which a page capture cannot see (it
        // paints white behind it). A stand-in backdrop of the usual tone goes behind it for the
        // picture only; the colours read above are the app's real ones.
        await page.addStyleTag({
          content: `html.shot-bg, html.shot-bg body { background: ${theme === 'dark' ? '#262628' : '#e9e7ea'} !important; }`
        })
        await page.evaluate(() => document.documentElement.classList.add('shot-bg'))
        await page.screenshot({ path: join(OUT!, `real-${theme}-${i + 1}.png`) })
        await page.evaluate(() => document.documentElement.classList.remove('shot-bg'))
      }
      await app.close()
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
  }
})
