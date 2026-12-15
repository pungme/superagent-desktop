import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, existsSync, copyFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * Cards that said Done / Waiting / Stopped wrongly (2026-12-15), on a CLONE of the real stores
 * (COVE_PERF_DATA, DONE_SHOTS, DONE_TAG before|after, COVE_APP_OUT = a build inside app/). The wepush
 * Conductor's cards #268, #262, #245 (WD-534), #243, #257 (WD-512), #237 (WD-513), #202 (WD-479),
 * each shot light and dark, and the states written to DONE_SHOTS/<tag>-states.json.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.DONE_SHOTS
const TAG = process.env.DONE_TAG ?? 'after'
const PROJECT = process.env.DONE_PROJECT ?? 'wepush'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const TICKETS = [268, 262, 245, 243, 257, 237, 202]

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
process.exit(0)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and DONE_SHOTS')

test('real data: what the cards say', async () => {
  test.setTimeout(300_000)
  const copy = mkdtempSync(join(tmpdir(), 'cove-done-data-'))
  for (const f of ['cove.db', 'cove.db-wal', 'cove.db-shm', 'transcripts.sqlite', 'transcripts.sqlite-wal', 'transcripts.sqlite-shm'])
    if (existsSync(join(DATA!, f))) execFileSync('cp', ['-c', join(DATA!, f), join(copy, f)])
  const fake = mkdtempSync(join(tmpdir(), 'cove-done-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_E2E_WAIT_MS: '4000',
      COVE_NO_GIT_FETCH: '1',
      COVE_USER_DATA: copy,
      COVE_E2E_MCP_URL_FILE: join(fake, 'mcp-url.txt'),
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
      localStorage.setItem('cove.sidebarCollapsed', '0')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(2200, 1300))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    mkdirSync(OUT!, { recursive: true })
    await page.waitForTimeout(15_000)
    // wepush lives in the WePush space: switch to it first.
    await page.evaluate((id) => window.cove.spacesReveal(id), process.env.DONE_WS_ID ?? '65af4b64-9c08-4e75-9321-2512e96ecd0c')
    await page.waitForTimeout(1500)
    const info = await page.evaluate(
      async ([name, tickets]) => {
        const tree = await window.cove.storeTree()
        const all = tree.flatMap((g) => g.workspaces)
        const w = all.find((x) => x.name === name)
        if (!w) throw new Error('no project ' + name + ' in ' + all.map((x) => x.name).join(','))
        const st = (await window.cove.conductorGet(w.id))!
        return (tickets as number[]).map((n) => {
          const s = st.sessions.find((x) => x.ticket === n)
          return s
            ? { ticket: n, title: s.title, state: s.state, why: s.stateWhy, pct: s.progress?.pct, chatId: s.chatId, status: s.status }
            : { ticket: n, missing: true }
        })
      },
      [PROJECT, TICKETS]
    )
    console.log('CARDS', JSON.stringify(info, null, 1))
    writeFileSync(join(OUT!, `${TAG}-states.json`), JSON.stringify(info, null, 1))
    await page.getByTestId('sidebar-conductor-row').filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    const compact = page.getByTestId('conductor-compact')
    if (await compact.isVisible()) await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    await page.waitForTimeout(1500)
    // The Stopped section is folded by default: open it so its cards are on screen.
    const stopped = panel.getByText(/^Stopped/).first()
    if (await stopped.count()) await stopped.click().catch(() => undefined)
    await page.waitForTimeout(800)
    for (const t of ['light', 'dark']) {
      await page.evaluate((x) => document.documentElement.setAttribute('data-theme', x), t)
      await page.waitForTimeout(400)
      for (const row of info) {
        if ('missing' in row) continue
        const card = panel.locator(`[data-chat="${row.chatId}"]`)
        if (!(await card.count())) {
          console.log('CARDS not on screen:', row.ticket)
          continue
        }
        try {
          await card.scrollIntoViewIfNeeded({ timeout: 5000 })
          // The whole card: opened (its pill, meter and reason line), not the slim row.
          // The list as the person sees it: the card in its section (slim row, pill, group label).
          await page.mouse.move(5, 5)
          await page.waitForTimeout(400)
          await page.screenshot({ path: join(OUT!, `${TAG}-${row.ticket}-${t}-list.png`) })
          const bb = (await card.boundingBox())!
          await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2)
          await page.waitForTimeout(500)
          const show = card.getByLabel('Show details')
          if (await show.count()) await show.first().click({ timeout: 3000, force: true }).catch(() => undefined)
          await page.mouse.move(5, 5)
          await page.waitForTimeout(500)
          await card.screenshot({ path: join(OUT!, `${TAG}-${row.ticket}-${t}.png`), timeout: 8000, animations: 'disabled' })
        } catch (e) {
          console.log('CARDS shot failed:', row.ticket, String(e).slice(0, 80))
        }
      }
    }
  } finally {
    await app.close()
  }
})
