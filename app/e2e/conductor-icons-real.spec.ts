import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync } from 'fs'
import { tmpdir } from 'os'

/**
 * Topic icons on a COPY of the user's real stores (COVE_PERF_DATA = a folder holding copies of
 * cove.db and transcripts.sqlite): every agent of the project gets a kind from its title and its
 * brief, few are left neutral, and the cards, the narrow column and the fleet strip show them in
 * light and dark. Opt-in; ICON_SHOTS=<folder> saves the pictures. The app runs on the copy and
 * spawns nothing that works.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.ICON_SHOTS
const PROJECT = process.env.ICON_PROJECT ?? 'superagent'

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
process.stdin.on('data', () => {})
setInterval(() => {}, 1000)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and ICON_SHOTS')

test('real data: every agent carries its kind', async () => {
  test.setTimeout(240_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-icons-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: DATA!,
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
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setSize(1440, 900)
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })

    // The kinds the Mac sends (the phone gets the same `icon` key).
    const kinds = await page.evaluate(async (name) => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!
      const st = (await window.cove.conductorGet(w.id))!
      return st.sessions.map((s) => [s.title, s.icon ?? '?'])
    }, PROJECT)
    console.log('ICONS', JSON.stringify(kinds, null, 1))
    expect(kinds.length).toBeGreaterThan(3)
    expect(kinds.every(([, k]) => k !== '?')).toBe(true)
    const neutral = kinds.filter(([, k]) => k === 'default').length
    expect(neutral).toBeLessThanOrEqual(Math.floor(kinds.length / 10))
    const status = kinds.find(([t]) => t === 'Agent status: stop marking unfinished as Done')
    if (status) expect(status[1]).toBe('bug')

    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    await page.waitForTimeout(800)
    mkdirSync(OUT!, { recursive: true })
    const shot = (n: string): Promise<Buffer> =>
      page.screenshot({ path: join(OUT!, `icons-${n}.png`) })
    const theme = async (dark: boolean): Promise<void> => {
      await page.evaluate(
        (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
        dark
      )
      await page.waitForTimeout(300)
    }
    // Every card's tile is tinted (never the bare grey tile of no kind).
    const tiles = panel.locator('.cr-icon')
    expect(await tiles.count()).toBeGreaterThan(3)
    await theme(false)
    await shot('cards-light')
    await theme(true)
    await shot('cards-dark')

    // The narrow column beside To-dos.
    await theme(false)
    await page.getByRole('button', { name: 'Todo' }).click()
    await page.waitForTimeout(700)
    await shot('mini-light')
    await theme(true)
    await shot('mini-dark')
    await page.getByRole('button', { name: 'Todo' }).click()
    await page.waitForTimeout(600)

    // An opened agent: the header tile and the fleet strip.
    await theme(false)
    await panel.locator('.cr .cr-open').first().click()
    await expect(page.getByTestId('conductor-inspector').last()).toBeVisible()
    await page.waitForTimeout(700)
    await shot('open-light')
    await theme(true)
    await shot('open-dark')
  } finally {
    await app.close()
  }
})
