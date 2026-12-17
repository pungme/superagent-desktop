import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * Ready to check sits right under Needs you in the agents list (2026-12-17, the person: "make no
 * sense that ready to check goes all the way to the bottom of the list?"). On a COPY of the real
 * stores (COVE_PERF_DATA, cloned with cp -c), READY_SHOTS = where the pictures go, READY_PROJECT =
 * the project (default: the one with the most open agents). Reads the section labels top to bottom
 * and checks the order Needs you, Ready to check, Working, Later, Waiting, Done; light and dark.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.READY_SHOTS
const WANT = process.env.READY_PROJECT

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and READY_SHOTS')

const WANT_ORDER = ['Needs you', 'Ready to check', 'Working', 'Later', 'Waiting', 'Done']

test('real data: Ready to check comes right after Needs you', async () => {
  test.setTimeout(240_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-ready-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const entry = join(__dirname, '..', 'out', 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry, '--use-mock-keychain', '--password-store=basic'],
    env: { ...process.env, COVE_E2E_QUIET: '1', COVE_USER_DATA: DATA!, COVE_E2E_CLAUDE_BIN: join(fake, 'claude'), NODE_ENV: 'production' }
  })
  mkdirSync(OUT!, { recursive: true })
  // The sidebar follows the Mac's appearance (nativeTheme), the rest data-theme: switch both.
  const theme = async (page: Page, dark: boolean): Promise<void> => {
    await app.evaluate(({ nativeTheme }, d) => (nativeTheme.themeSource = d ? 'dark' : 'light'), dark)
    await page.evaluate((d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'), dark)
  }
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      for (const k of Object.keys(localStorage))
        if (k.startsWith('cove.conductor.filter:')) localStorage.removeItem(k)
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const pick = await page.evaluate(async (want) => {
      const tree = await window.cove.storeTree()
      let best: { name: string; open: number; states: Record<string, number> } | null = null
      for (const w of tree.flatMap((g) => g.workspaces)) {
        const st = await window.cove.conductorGet(w.id)
        if (!st) continue
        const live = st.sessions.filter((s) => s.status !== 'closed')
        const states: Record<string, number> = {}
        for (const s of live) states[s.state ?? s.status] = (states[s.state ?? s.status] ?? 0) + 1
        if (want ? w.name === want : !best || live.length > best.open) best = { name: w.name, open: live.length, states }
      }
      return best
    }, WANT)
    expect(pick, 'a project with a Conductor').toBeTruthy()
    console.log('PROJECT', pick!.name, 'open agents', pick!.open, JSON.stringify(pick!.states))
    expect(pick!.open).toBeGreaterThanOrEqual(17)

    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: pick!.name }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    await page.waitForTimeout(2000)
    const labels = await panel
      .getByTestId('conductor-group-label')
      .evaluateAll((els) => els.map((e) => (e.textContent ?? '').replace(/\d+$/, '').trim()))
    console.log('LABELS', JSON.stringify(labels))
    const seen = labels.filter((l) => WANT_ORDER.includes(l))
    expect(seen).toEqual(WANT_ORDER.filter((l) => seen.includes(l)))
    expect(seen).toContain('Ready to check')

    for (const dark of [false, true]) {
      await theme(page, dark)
      await page.waitForTimeout(1500)
      await page.screenshot({ path: join(OUT!, `ready-order-${pick!.name}-${dark ? 'dark' : 'light'}.png`) })
    }
  } finally {
    await app.close()
  }
})
