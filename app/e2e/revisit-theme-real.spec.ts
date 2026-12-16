import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'

/**
 * Real data: projects the window let go of (shared/mount-keep.ts) come back whole, in each theme.
 *
 *   COVE_PERF_DATA=<copies of cove.db + transcripts.sqlite> REVISIT_SHOTS=<dir> npx playwright test e2e/revisit-theme-real.spec.ts
 *
 * The theme is chosen in Settings as the person does (it also sets the native window's appearance,
 * which the see-through sidebar shows), every Conductor is visited, then the window is made to let
 * the hidden ones go fast (localStorage cove.mountKeepMs / cove.mountKeepRecent) and the test waits
 * until their views are really gone. Two of them are opened again: their agents list draws, and the
 * whole sidebar is there and readable (Today, Routines, Recents, the Conductor header, every card's
 * name in ink that differs from its face). Pictures with a stand-in backdrop behind the sidebar (a page
 * capture cannot see the Mac's vibrancy), plus one CONTROL picture per theme made the old way
 * (data-theme flipped by hand, no backdrop) before anything was let go.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.REVISIT_SHOTS
test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and REVISIT_SHOTS')

const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
process.stdin.on('data', () => {})
setInterval(() => {}, 1000)
`

const launch = (tmp: string, data: string): Promise<ElectronApplication> =>
  electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'),
      COVE_NO_GIT_FETCH: '1',
      NODE_ENV: 'production'
    }
  })

/** Luminance of a CSS colour, 0-255, and its alpha. */
function lum(c: string): { l: number; a: number } {
  const [r, g, b, a = 1] = (c.match(/[\d.]+/g) ?? ['0', '0', '0', '0']).map(Number)
  return { l: 0.299 * r + 0.587 * g + 0.114 * b, a }
}

async function shot(page: Page, theme: string, path: string): Promise<void> {
  await page.addStyleTag({
    content: `html.shot-bg, html.shot-bg body { background: ${theme === 'dark' ? '#262628' : '#e9e7ea'} !important; }`
  })
  await page.evaluate(() => document.documentElement.classList.add('shot-bg'))
  await page.screenshot({ path })
  await page.evaluate(() => document.documentElement.classList.remove('shot-bg'))
}

test('projects let go of come back whole, light and dark', async () => {
  test.setTimeout(15 * 60_000)
  mkdirSync(OUT!, { recursive: true })
  const tmp = mkdtempSync(join(tmpdir(), 'cove-revisit-'))
  writeFileSync(join(tmp, 'claude'), FAKE)
  chmodSync(join(tmp, 'claude'), 0o755)
  const data = join(tmp, 'data')
  mkdirSync(data)
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  execFileSync('chmod', ['-R', 'u+w', data])
  const report: Record<string, unknown>[] = []
  try {
    for (const theme of ['light', 'dark'] as const) {
      // 1. Choose the theme in Settings, as the person does, then start again with it saved.
      let app = await launch(tmp, data)
      let page = await app.firstWindow()
      await page.waitForSelector('.sidebar', { timeout: 90_000 })
      await page.evaluate(() => {
        localStorage.setItem('cove.onboarded', '1')
        localStorage.setItem('cove.connectionsOffered', '1')
        localStorage.setItem('cove.mountKeepMs', '8000')
        localStorage.setItem('cove.mountKeepRecent', '1')
      })
      await page.click('.sidebar-settings[title="Settings"]')
      await page.locator('.mode-switch-btn', { hasText: theme === 'dark' ? 'Dark' : 'Light' }).click()
      await page.waitForTimeout(800)
      await app.close()
      app = await launch(tmp, data)
      page = await app.firstWindow()
      await page.waitForSelector('.sidebar', { timeout: 90_000 })
      await app.evaluate(({ BrowserWindow }) => {
        const w = BrowserWindow.getAllWindows().find((x) => !x.isAlwaysOnTop())!
        w.setSize(1440, 900)
      })
      const rows = page.getByTestId('sidebar-conductor-row')
      await expect(rows.first()).toBeVisible({ timeout: 60_000 })
      expect(await page.evaluate(() => document.documentElement.getAttribute('data-theme'))).toBe(theme)

      // 2. Visit every Conductor, then stay on the first.
      const n = await rows.count()
      const names: string[] = []
      for (let i = 0; i < n; i++) {
        names.push((await rows.nth(i).locator('.sidebar-conductor-name').innerText()).trim())
        await rows.nth(i).locator('.sidebar-conductor-name').click()
        await page.waitForTimeout(1200)
      }
      await rows.first().locator('.sidebar-conductor-name').click()
      const hosts = (): Promise<number> => page.locator('.workspace-host').count()
      const mountedBefore = await hosts()

      // CONTROL: the old picture method, before anything was let go: data-theme flipped by hand to
      // the other theme, no backdrop. If this looks broken too, the method was the fault.
      const other = theme === 'light' ? 'dark' : 'light'
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), other)
      await page.waitForTimeout(500)
      await page.screenshot({ path: join(OUT!, `control-old-method-${other}-on-${theme}-window.png`) })
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
      await page.waitForTimeout(500)

      // 3. The window lets the hidden ones go (8 s, keep the most recent 1).
      await expect.poll(hosts, { timeout: 60_000 }).toBeLessThan(mountedBefore)
      const mountedAfter = await hosts()

      // 4. Open two of them again.
      for (let i = 1; i <= Math.min(2, n - 1); i++) {
        const wsCount = await hosts()
        const t0 = Date.now()
        await rows.nth(i).locator('.sidebar-conductor-name').click()
        await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, {
          timeout: 30_000
        })
        const ms = Date.now() - t0
        await page.waitForTimeout(1500)
        const cards = await page.locator('[data-testid=conductor-panel]:visible .cr').count()
        // The whole sidebar is there and readable.
        const side = await page.evaluate(() => {
          const sb = document.querySelector('.sidebar')!
          const text = (sb as HTMLElement).innerText
          const rowsEl = [...document.querySelectorAll('[data-testid=sidebar-conductor-row]')]
          return {
            text,
            cards: rowsEl.map((r) => {
              const name = r.querySelector('.sidebar-conductor-name') as HTMLElement | null
              return {
                name: name?.innerText.trim() ?? '',
                ink: name ? getComputedStyle(name).color : '',
                face: getComputedStyle(r).backgroundColor,
                h: (r as HTMLElement).getBoundingClientRect().height
              }
            })
          }
        })
        for (const word of ['Today', 'Routines'])
          expect(side.text, `sidebar shows ${word}`).toContain(word)
        expect(side.text.toUpperCase(), 'sidebar shows Recents').toContain('RECENTS')
        expect(side.text.toUpperCase(), 'sidebar shows the Conductor header').toContain('CONDUCTOR')
        expect(side.cards.length).toBe(n)
        for (const c of side.cards) {
          expect(c.name.length, 'every card has its name').toBeGreaterThan(0)
          const ink = lum(c.ink)
          const face = lum(c.face)
          // Ink must stand out from an opaque face; on a see-through face, from the theme's backdrop.
          const behind = face.a > 0.3 ? face.l : theme === 'dark' ? 38 : 233
          expect(Math.abs(ink.l - behind), `${c.name}: ink ${c.ink} on ${c.face}`).toBeGreaterThan(90)
        }
        report.push({ theme, project: names[i], mountedBefore, mountedAfter, hostsBeforeClick: wsCount, ms, cards })
        console.log('REVISIT', JSON.stringify(report[report.length - 1]))
        expect(cards).toBeGreaterThan(0)
        await shot(page, theme, join(OUT!, `revisit-${i}-${theme}.png`))
      }
      await app.close()
    }
  } finally {
    writeFileSync(join(OUT!, 'revisit.json'), JSON.stringify(report, null, 1))
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
  }
})
