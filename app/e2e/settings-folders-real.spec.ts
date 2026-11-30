import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, rmSync } from 'fs'
import { tmpdir } from 'os'

/**
 * Settings → Advanced on a COPY of real stores (COVE_PERF_DATA): opening it never measures the agent
 * folders (no `du`), and Calculate answers "off in a test copy" instead of walking real folders.
 * Also the Conductor list: no identical "~12%" on stopped agents. Opt-in; FOLDERS_SHOTS=<folder>.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.FOLDERS_SHOTS
const PROJECT = process.env.FOLDERS_PROJECT ?? 'wepush'
const FAKE = `#!${process.execPath}
const a = process.argv.slice(2)
if (a[0] === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (a[0] === 'auth' && a[1] === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`
test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and FOLDERS_SHOTS')

test('real data: no du at Settings open, no guessed % on stopped agents', async () => {
  test.setTimeout(240_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-folders-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: DATA!,
      COVE_PERF_DATA: DATA!,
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
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    mkdirSync(OUT!, { recursive: true })
    const theme = (d: boolean): Promise<void> =>
      page.evaluate((x) => document.documentElement.setAttribute('data-theme', x ? 'dark' : 'light'), d)

    // Conductor list
    const rows = page.getByTestId('sidebar-conductor-row').filter({ hasText: PROJECT })
    await rows.first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    await page.waitForTimeout(1500)
    const shown = await page.evaluate(async (name) => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!
      const st = (await window.cove.conductorGet(w.id))!
      return st.sessions.filter((s) => s.status !== 'closed').map((s) => ({ state: s.state, p: s.progress }))
    }, PROJECT)
    console.log('PROGRESS', JSON.stringify(shown))
    for (const s of shown)
      if ((s.state === 'waiting' || s.state === 'idle') && s.p) expect(s.p.source).not.toBe('phase')
    await theme(false)
    await page.screenshot({ path: join(OUT!, 'conductor-light.png') })
    await theme(true)
    await page.waitForTimeout(300)
    await page.screenshot({ path: join(OUT!, 'conductor-dark.png') })

    // Settings → Advanced
    await page.click('.sidebar-settings[title="Settings"]')
    await page.click('.settings-nav-item:has-text("Advanced")')
    const usage = page.getByTestId('settings-usage')
    await expect(usage).toContainText('CPU', { timeout: 20_000 })
    await page.waitForTimeout(3500)
    await expect(usage).not.toContainText('agent folders')
    const calc = page.getByTestId('settings-folders-calc')
    await expect(calc).toBeVisible()
    await theme(false)
    await page.screenshot({ path: join(OUT!, 'advanced-light.png') })
    await theme(true)
    await page.waitForTimeout(300)
    await page.screenshot({ path: join(OUT!, 'advanced-dark.png') })
    await calc.click()
    await expect(usage).toContainText('off in a test copy', { timeout: 10_000 })
    await page.screenshot({ path: join(OUT!, 'advanced-after-click-dark.png') })
  } finally {
    await app.close()
    rmSync(fake, { recursive: true, force: true })
  }
})
