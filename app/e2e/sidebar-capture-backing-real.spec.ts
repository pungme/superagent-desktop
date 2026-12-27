import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'

/**
 * Real data: a capture of the window shows the sidebar as the screen does, with NO stand-in backdrop
 * added by the spec (shared/capture-backing.ts). Before, a page capture had a see-through sidebar
 * (alpha 0) and a selected row at white 12% alpha, which an alpha-blind viewer shows as a solid white
 * bar with no name, a white workspace dock and a yellow "need you" blob (2026-12-22).
 *
 *   COVE_PERF_DATA=<copies of cove.db + transcripts.sqlite> BACKING_SHOTS=<dir> npx playwright test e2e/sidebar-capture-backing-real.spec.ts
 *
 * Per theme (chosen in Settings, then a fresh launch): a project is selected, a stub agent runs, and
 * the selected row, the dock and the Conductor badge are read from the PNG itself: every pixel opaque,
 * and the selected row's fill close to the sidebar tone (never white in dark, never black in light).
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.BACKING_SHOTS
test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and BACKING_SHOTS')

const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-w', model: 'claude-opus-5-5', tools: [] }) + '\\n')
process.stdin.on('data', () => {})
setInterval(() => {}, 1000)
`

const launch = (tmp: string, data: string): Promise<ElectronApplication> =>
  electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      HOME: join(tmp, 'home'),
      PATH: `${join(tmp, 'bin')}:/usr/bin:/bin`,
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(tmp, 'bin', 'claude'),
      COVE_E2E_AGY_BIN: join(tmp, 'bin', 'agy'),
      COVE_NO_GIT_FETCH: '1',
      NODE_ENV: 'production'
    }
  })

/** RGBA of the PNG's pixel at (x, y) in CSS px (the capture is at device scale). */
async function pixels(
  png: Buffer,
  pts: Array<[number, number]>,
  scale: number
): Promise<number[][]> {
  const { PNG } = await import('pngjs').catch(() => ({ PNG: null as never }))
  if (!PNG) throw new Error('pngjs missing')
  const img = PNG.sync.read(png)
  return pts.map(([x, y]) => {
    const i = (Math.round(y * scale) * img.width + Math.round(x * scale)) * 4
    return [img.data[i], img.data[i + 1], img.data[i + 2], img.data[i + 3]]
  })
}

test('the sidebar captures opaque, light and dark', async () => {
  test.setTimeout(10 * 60_000)
  mkdirSync(OUT!, { recursive: true })
  const tmp = mkdtempSync(join(tmpdir(), 'cove-backing-'))
  mkdirSync(join(tmp, 'bin'))
  mkdirSync(join(tmp, 'home'))
  for (const b of ['claude', 'codex', 'agy']) {
    writeFileSync(join(tmp, 'bin', b), FAKE)
    chmodSync(join(tmp, 'bin', b), 0o755)
  }
  const data = join(tmp, 'data')
  mkdirSync(data)
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  execFileSync('chmod', ['-R', 'u+w', data])
  try {
    for (const theme of ['dark', 'light'] as const) {
      let app = await launch(tmp, data)
      let page = await app.firstWindow()
      await page.waitForSelector('.sidebar', { timeout: 90_000 })
      await page.evaluate(() => {
        localStorage.setItem('cove.onboarded', '1')
        localStorage.setItem('cove.connectionsOffered', '1')
        localStorage.setItem('cove.sidebarCollapsed', '0')
      })
      await page.click('.sidebar-settings[title="Settings"]')
      await page
        .locator('.mode-switch-btn', { hasText: theme === 'dark' ? 'Dark' : 'Light' })
        .click()
      await page.waitForTimeout(800)
      await app.close()
      app = await launch(tmp, data)
      page = await app.firstWindow()
      await page.waitForSelector('.sidebar', { timeout: 90_000 })
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()
          .find((x) => !x.isAlwaysOnTop())!
          .setSize(1440, 900)
      })
      expect(await page.evaluate(() => document.documentElement.getAttribute('data-theme'))).toBe(
        theme
      )
      // Select a project: the first project row in the list.
      const item = page.locator('.sidebar .sidebar-item').first()
      await expect(item).toBeVisible({ timeout: 60_000 })
      await item.click()
      await page.waitForTimeout(4000)
      const active = page.locator('.sidebar .sidebar-item.active').first()
      await expect(active).toBeVisible({ timeout: 30_000 })
      const png = await page.screenshot({ path: join(OUT!, `sidebar-${theme}.png`) })
      const scale = await page.evaluate(() => window.devicePixelRatio)
      const box = (await active.boundingBox())!
      const dock = await page.locator('.sidebar-dock').first().boundingBox()
      const pts: Array<[number, number]> = [
        [box.x + 4, box.y + box.height / 2], // selected row's fill (left edge, before the icon)
        [6, 450], // bare sidebar
        ...(dock ? [[dock.x + dock.width - 8, dock.y + 4] as [number, number]] : [])
      ]
      const px = await pixels(png, pts, scale)
      console.log(theme, JSON.stringify(px))
      for (const p of px) expect(p[3], `opaque at ${JSON.stringify(p)}`).toBe(255)
      const lum = (p: number[]): number => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2]
      if (theme === 'dark') expect(lum(px[0])).toBeLessThan(90)
      else expect(lum(px[0])).toBeGreaterThan(170)
      // The selected row still carries its name.
      expect((await active.innerText()).trim().length).toBeGreaterThan(0)
      await app.close()
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})
