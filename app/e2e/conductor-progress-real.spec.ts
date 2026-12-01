import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import {
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  chmodSync,
  rmSync,
  existsSync,
  readFileSync
} from 'fs'
import { tmpdir } from 'os'

/**
 * Estimated progress on a COPY of the user's real stores (COVE_PERF_DATA = a folder holding copies
 * of cove.db and transcripts.sqlite): the real agents' own task lists and tool histories give their
 * numbers. One agent is set running by a stand-in `claude` that writes a real TodoWrite (2 of 4
 * done, one in progress → 63%) and then never finishes; another waits on a permission. Opt-in;
 * PROGRESS_SHOTS=<folder> saves the pictures (cards, opened agent, fleet ring; light and dark).
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.PROGRESS_SHOTS
const PROJECT = process.env.PROGRESS_PROJECT ?? 'superagent'

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) { console.log('Header'); process.exit(0) }
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-p', model: 'claude-opus-5-5', tools: [] })
let n = 0
process.stdin.on('data', () => {
  n++
  const todos = [
    { content: 'Read the card code', status: 'completed', activeForm: 'Reading' },
    { content: 'Write the estimator', status: 'completed', activeForm: 'Writing' },
    { content: 'Draw the bar and ring', status: 'in_progress', activeForm: 'Drawing' },
    { content: 'Test light and dark', status: 'pending', activeForm: 'Testing' }
  ]
  out({ type: 'assistant', session_id: 's-p', message: { id: 'm' + n, role: 'assistant', model: 'claude-opus-5-5',
    content: [{ type: 'tool_use', id: 'tu' + n, name: 'TodoWrite', input: { todos } }] } })
  out({ type: 'user', session_id: 's-p', message: { role: 'user',
    content: [{ type: 'tool_result', tool_use_id: 'tu' + n, content: 'Todos have been modified successfully' }] } })
})
setInterval(() => {}, 1000)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and PROGRESS_SHOTS')

test('real data: every agent shows an honest estimated progress', async () => {
  test.setTimeout(240_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-progress-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const urlFile = join(fake, 'mcp-url.txt')
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: DATA!,
      COVE_E2E_MCP_URL_FILE: urlFile,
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
    await expect.poll(() => existsSync(urlFile), { timeout: 30_000 }).toBe(true)
    const mcp = readFileSync(urlFile, 'utf8')

    const info = await page.evaluate(async (name) => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!
      const st = (await window.cove.conductorGet(w.id))!
      const live = st.sessions.filter((s) => s.status !== 'closed')
      return {
        ws: w.id,
        quiet: live.filter((s) => s.status === 'idle').map((s) => s.chatId),
        before: live.map((s) => ({ title: s.title, status: s.status, progress: s.progress }))
      }
    }, PROJECT)
    console.log('PROGRESS before', JSON.stringify(info.before, null, 1))

    const running = info.quiet[0]
    const asking = info.quiet[1]
    await page.evaluate(([id]) => void window.cove.conductorSend(id, 'Keep going.'), [running])
    void fetch(`${mcp}?ws=${info.ws}&chat=${asking}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream'
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'permission_prompt',
          arguments: { tool_name: 'Bash', input: { command: 'npm run build' } }
        }
      })
    })
      .then((r) => r.text())
      .catch(() => undefined)

    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    const mine = rows.filter({ hasText: PROJECT })
    await mine.first().click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    await expect(panel.locator('.cr.working')).toHaveCount(1, { timeout: 30_000 })
    // Real agents may also wait on a question; the one asked for permission here is among them.
    await expect(panel.locator(`.cr.needs-you[data-chat="${asking}"]`)).toHaveCount(1, {
      timeout: 30_000
    })
    // The running agent's own task list: 2 done + 1 in progress of 4.
    const runCard = panel.locator(`.cr[data-chat="${running}"]`)
    await expect(runCard.getByTestId('agent-progress')).toHaveText('63%', { timeout: 30_000 })
    await expect(runCard.getByTestId('agent-progress-bar')).toHaveAttribute('data-pct', '63')
    // The needs-you one keeps its number (if it has one) in its amber pill; the number never
    // repeats "needs you".
    const askText = panel.locator(`.cr[data-chat="${asking}"]`).getByTestId('agent-progress')
    if (await askText.count()) await expect(askText).toHaveText(/^\d+%$/)
    // The pill is the meter: one width on every open card, so every card's number ends at one x
    // (2026-12-01, "the progress bar should show in the same width for every list").
    const meters = await panel.locator('.cr-pill.cr-meter').evaluateAll((els) =>
      els.map((e) => {
        const r = e.getBoundingClientRect()
        return { w: Math.round(r.width), right: Math.round(r.right) }
      })
    )
    console.log('PROGRESS meters', JSON.stringify(meters))
    expect(meters.length).toBeGreaterThan(0)
    expect(new Set(meters.map((m) => m.w)).size).toBe(1)
    expect(new Set(meters.map((m) => m.right)).size).toBe(1)
    // Done agents read 100%; no card shows a number above 100 or a guess without "~".
    const after = await page.evaluate(async (ws) => {
      const st = (await window.cove.conductorGet(ws))!
      return st.sessions
        .filter((s) => s.status !== 'closed')
        .map((s) => ({
          title: s.title,
          status: s.status,
          summary: !!s.summary,
          state: s.state,
          progress: s.progress
        }))
    }, info.ws)
    console.log('PROGRESS after', JSON.stringify(after, null, 1))
    for (const s of after) {
      if (!s.progress) continue
      expect(s.progress.pct).toBeGreaterThanOrEqual(0)
      expect(s.progress.pct).toBeLessThanOrEqual(100)
      if (s.progress.source === 'phase' && s.progress.detail !== 'done')
        expect(s.progress.approx).toBe(true)
      if (s.state === 'done') expect(s.progress.pct).toBe(100)
    }
    // The sidebar's hover lists the numbers.
    await expect(mine.first()).toHaveAttribute('title', /\d+%/)

    mkdirSync(OUT!, { recursive: true })
    const shot = async (name: string): Promise<void> => {
      await page.screenshot({ path: join(OUT!, `progress-${name}.png`) })
    }
    const theme = (dark: boolean): Promise<void> =>
      page.evaluate(
        (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
        dark
      )
    await page.waitForTimeout(800)
    await theme(false)
    await shot('cards-light')
    await theme(true)
    await page.waitForTimeout(300)
    await shot('cards-dark')
    // A wide window, where the agents column has room for the meter's words: every pill one
    // width, ending at one x, in light and dark.
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setSize(2400, 1000)
    })
    await page.waitForTimeout(800)
    const wide = await panel.locator('.cr-pill.cr-meter').evaluateAll((els) =>
      els.map((e) => {
        const r = e.getBoundingClientRect()
        return { w: Math.round(r.width), right: Math.round(r.right) }
      })
    )
    console.log('PROGRESS meters wide', JSON.stringify(wide))
    expect(new Set(wide.map((m) => m.w)).size).toBe(1)
    expect(new Set(wide.map((m) => m.right)).size).toBe(1)
    const list = panel.locator('.cd-list')
    await list.screenshot({ path: join(OUT!, 'progress-list-wide-dark.png') })
    await theme(false)
    await page.waitForTimeout(300)
    await list.screenshot({ path: join(OUT!, 'progress-list-wide-light.png') })
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setSize(1440, 900)
    })
    await page.waitForTimeout(500)

    // The opened agent: the bar under its header, "63% done" in its line and in the strip's hover.
    await theme(false)
    await runCard.locator('.cr-open').click()
    const insp = page.locator(`[data-testid=conductor-inspector][data-chat="${running}"]`)
    await expect(insp).toBeVisible()
    await expect(insp.getByTestId('agent-header').getByTestId('agent-progress')).toHaveText(
      '63% done'
    )
    await page.waitForTimeout(800)
    await shot('open-light')
    await theme(true)
    await page.waitForTimeout(300)
    await shot('open-dark')
    await theme(false)
    await page.locator(`[data-testid=fleet-chip][data-chat="${running}"]`).hover()
    await page.waitForTimeout(500)
    await expect(page.getByTestId('fleet-tip')).toContainText('63% done')
    await shot('fleet-hover')
  } finally {
    await app.close()
    rmSync(fake, { recursive: true, force: true })
  }
})
