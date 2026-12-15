import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, writeFileSync, chmodSync } from 'fs'
import { tmpdir } from 'os'

/**
 * Superagent's own CPU on a COPY of the real stores, with the Conductor open (35+ agents):
 * renderer, GPU and main, averaged over 20 s in three states: in front, behind another app
 * ("away"), and hidden. Opt-in: COVE_PERF_DATA=<copy folder> APP_CPU=1. The app spawns nothing.
 */
const DATA = process.env.COVE_PERF_DATA
const PROJECT = process.env.FILTER_PROJECT ?? 'opencrew'
const FAKE = `#!${process.execPath}
const a = process.argv.slice(2)
if (a[0] === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (a[0] === 'auth' && a[1] === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`
test.skip(!DATA || process.env.APP_CPU !== '1', 'set COVE_PERF_DATA and APP_CPU=1')

test('real data: Superagent CPU in front, away and hidden', async () => {
  test.setTimeout(300_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-cpu-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const app = await electron.launch({
    args: [join(__dirname, '..', '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: DATA!,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      COVE_E2E_QUIET: '1',
      NODE_ENV: 'production'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { state: 'attached', timeout: 60_000 })
    await page.waitForTimeout(3000)
    console.log('SIDEBAR', JSON.stringify(await page.evaluate(() => { const e = document.querySelector('.sidebar') as HTMLElement; const r = e.getBoundingClientRect(); return { w: r.width, h: r.height, vis: getComputedStyle(e).visibility, disp: getComputedStyle(e).display, op: getComputedStyle(e).opacity, root: document.documentElement.className, win: [innerWidth, innerHeight], pe: e.parentElement?.className } })))
    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    console.log('ROWS', JSON.stringify(await rows.allInnerTexts()))
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, { timeout: 30_000 })
    const cards = await page.getByTestId('conductor-session').count()
    console.log('CARDS', cards)
    const send = (ch: string, v: boolean): Promise<void> =>
      page.evaluate(
        ([c, val]) => {
          const ev = (window as unknown as { electron: { ipcRenderer: { emit?: (...a: unknown[]) => void } } }).electron
          return Promise.resolve(void ev)
        },
        [ch, v] as [string, boolean]
      ).then(() =>
        app.evaluate(({ BrowserWindow }, a) => {
          BrowserWindow.getAllWindows()[0].webContents.send(a.c, a.v)
          return true
        }, { c: ch, v }).then(() => undefined)
      )
    const sample = async (label: string): Promise<void> => {
      await page.waitForTimeout(3000)
      const sums: Record<string, number> = {}
      const N = 20
      for (let i = 0; i < N; i++) {
        const m = await app.evaluate(({ app }) =>
          app.getAppMetrics().map((p) => ({ t: p.type, c: p.cpu.percentCPUUsage }))
        )
        for (const p of m) sums[p.t] = (sums[p.t] ?? 0) + p.c
        await page.waitForTimeout(1000)
      }
      const out = Object.fromEntries(Object.entries(sums).map(([k, v]) => [k, +(v / N).toFixed(1)]))
      console.log('CPU', label, JSON.stringify(out))
    }
    await send('app:window-visible', true)
    await send('app:focus', true)
    await sample('front')
    await send('app:focus', false)
    await sample('away')
    await send('app:window-visible', false)
    await sample('hidden')
  } finally {
    await app.close()
  }
})
