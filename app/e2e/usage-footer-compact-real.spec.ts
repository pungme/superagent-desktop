import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync } from 'fs'
import { tmpdir } from 'os'

/**
 * The usage meter at the foot of the sidebar, on a COPY of real stores (COVE_PERF_DATA), at several
 * sidebar widths, light and dark, with usage at 42%, 99% and not read yet. Narrow sidebars get the
 * compact meter (logo in a ring + %), never a truncated name or an empty bar.
 * Opt-in: USAGE_SHOTS=<folder>.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.USAGE_SHOTS
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const FAKE = `#!${process.execPath}
const a = process.argv.slice(2)
if (a[0] === '--version') { console.log('2.1.332 (Claude Code)'); process.exit(0) }
if (a[0] === 'auth' && a[1] === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'admin+claude@songpush.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`
test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and USAGE_SHOTS')

const WIDTHS = [200, 240, 280, 340]
const CASES: { name: string; five: number | null; week: number | null }[] = [
  { name: '42', five: 42, week: 18 },
  { name: '99', five: 99, week: 71 },
  { name: 'none', five: null, week: null }
]

for (const c of CASES) {
  test(`usage footer, ${c.name}`, async () => {
    test.setTimeout(240_000)
    const data = mkdtempSync(join(tmpdir(), 'cove-usage-data-'))
    execFileSync('cp', ['-cR', `${DATA}/.`, data])
    const soon = Date.now() + 2 * 3_600_000
    writeFileSync(
      join(data, 'accounts.json'),
      JSON.stringify({
        accounts: [],
        usage:
          c.five === null
            ? {}
            : {
                'claude:login': {
                  windows: [
                    { label: '5-hour', percent: c.five, resetsAt: soon },
                    { label: 'Weekly', percent: c.week, resetsAt: soon + 3 * 86_400_000 }
                  ],
                  at: Date.now()
                }
              }
      })
    )
    const fake = mkdtempSync(join(tmpdir(), 'cove-usage-fake-'))
    writeFileSync(join(fake, 'claude'), FAKE)
    chmodSync(join(fake, 'claude'), 0o755)
    const app = await electron.launch({
      args: [join(APP_OUT, 'main', 'index.js'), '--use-mock-keychain', '--password-store=basic'],
      env: {
        ...process.env,
        COVE_USER_DATA: data,
        COVE_PERF_DATA: data,
        COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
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
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1300, 800))
      mkdirSync(OUT!, { recursive: true })
      for (const w of WIDTHS) {
        await page.evaluate((x) => localStorage.setItem('cove.sidebarWidth', String(x)), w)
        await page.reload()
        await page.waitForSelector('.usage-footer-btn', { timeout: 60_000 })
        await page.waitForTimeout(1200)
        const btn = page.locator('.usage-footer-btn')
        if (c.five !== null) await expect(btn).toContainText(`${c.five}%`)
        // Nothing in the foot spills past the sidebar, and the gear and collapse stay whole.
        const side = (await page.locator('.sidebar').boundingBox())!
        for (const b of await page.locator('.sidebar-footer > *').all()) {
          const r = (await b.boundingBox())!
          expect(r.x + r.width).toBeLessThanOrEqual(side.x + side.width + 0.5)
        }
        await expect(page.locator('.sidebar-settings')).toHaveCount(2)
        const foot = (await page.locator('.sidebar-footer').boundingBox())!
        for (const dark of [false, true]) {
          await app.evaluate(({ nativeTheme }, d) => {
            nativeTheme.themeSource = d ? 'dark' : 'light'
          }, dark)
          await page.evaluate(
            (x) => document.documentElement.setAttribute('data-theme', x ? 'dark' : 'light'),
            dark
          )
          // The sidebar is see-through (window vibrancy), which a test window paints white;
          // stand in a vibrancy-like tone so dark mode's light text can be seen.
          await page.evaluate((d) => {
            let st = document.getElementById('e2e-vibrancy')
            if (!st) {
              st = document.createElement('style')
              st.id = 'e2e-vibrancy'
              document.head.appendChild(st)
            }
            st.textContent = `.sidebar { background: ${d ? '#2c2b2e' : '#e9e7e4'} !important }`
          }, dark)
          await page.waitForTimeout(400)
          await page.screenshot({
            path: join(OUT!, `${c.name}-w${w}-${dark ? 'dark' : 'light'}.png`),
            clip: { x: side.x, y: foot.y - 14, width: side.width + 12, height: foot.height + 18 }
          })
        }
        if (w === 200) {
          await btn.hover()
          await expect(page.locator('.usage-popover')).toBeVisible()
          await page.waitForTimeout(300)
          const pop = (await page.locator('.usage-popover').boundingBox())!
          await page.screenshot({
            path: join(OUT!, `${c.name}-w${w}-hover-dark.png`),
            clip: {
              x: side.x,
              y: pop.y - 8,
              width: Math.max(pop.width, side.width) + 24,
              height: foot.y + foot.height - pop.y + 12
            }
          })
          await page.mouse.move(900, 300)
          await page.waitForTimeout(300)
        }
      }
    } finally {
      await app.close()
    }
  })
}
