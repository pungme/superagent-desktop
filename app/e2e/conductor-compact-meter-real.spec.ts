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
import { copyFileSync } from 'fs'

/**
 * The compact agents column beside the browser pane draws the same "pill is the meter" as the
 * full list, never the old mini bar with a percentage row. Real-data copy; opt-in. Was: Estimated progress on a COPY of the user's real stores (COVE_PERF_DATA = a folder holding copies
 * of cove.db and transcripts.sqlite): the real agents' own task lists and tool histories give their
 * numbers. One agent is set running by a stand-in `claude` that writes a real TodoWrite (2 of 4
 * done, one in progress → 63%) and then never finishes; another waits on a permission. Opt-in;
 * METER_SHOTS=<folder> saves the pictures (cards, opened agent, fleet ring; light and dark).
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.METER_SHOTS
const PROJECT = process.env.METER_PROJECT ?? 'superagent'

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

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and METER_SHOTS')

test('compact column beside the browser: the pill is the meter', async () => {
  test.setTimeout(240_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-meter-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const urlFile = join(fake, 'mcp-url.txt')
  const entry = join(__dirname, '..', 'out', 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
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
    const info = await page.evaluate(async (name) => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!
      const st = (await window.cove.conductorGet(w.id))!
      const live = st.sessions.filter((s) => s.status !== 'closed')
      return { ws: w.id, quiet: live.filter((s) => s.status === 'idle').map((s) => s.chatId), n: live.length }
    }, PROJECT)
    console.log('METER agents', info.n)
    await page.evaluate(([id]) => void window.cove.conductorSend(id, 'Keep going.'), [info.quiet[0]])
    await page.getByTestId('sidebar-conductor-row').filter({ hasText: PROJECT }).first().click()
    await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, { timeout: 30_000 })
    mkdirSync(OUT!, { recursive: true })
    await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    const compact = page.getByTestId('conductor-compact')
    await expect(compact).toBeVisible({ timeout: 15_000 })
    await expect(compact.locator('.cr-compact.working .cr-meter')).toHaveCount(1, { timeout: 30_000 })
    const theme = (t: string): Promise<void> =>
      page.evaluate((x) => document.documentElement.setAttribute('data-theme', x), t)
    for (const [w, h] of [
      [1440, 900],
      [1024, 720]
    ]) {
      await page.setViewportSize({ width: w, height: h })
      await page.waitForTimeout(500)
      // The old mini bar and its percentage row are gone; the pills are one width, one right edge.
      await expect(compact.locator('.ap-inline')).toHaveCount(0)
      const m = await compact.locator('.cr-meter').evaluateAll((els) =>
        els.map((e) => {
          const r = e.getBoundingClientRect()
          return { w: Math.round(r.width), right: Math.round(r.right), n: e.querySelector('.cr-meter-n')?.textContent }
        })
      )
      console.log('METER compact', w, JSON.stringify(m))
      expect(m.length).toBeGreaterThan(0)
      expect(new Set(m.map((x) => x.w)).size).toBe(1)
      expect(new Set(m.map((x) => x.right)).size).toBe(1)
      for (const t of ['light', 'dark']) {
        await theme(t)
        await page.waitForTimeout(350)
        await compact.screenshot({ path: join(OUT!, `compact-${w}-${t}.png`) })
        await page.screenshot({ path: join(OUT!, `window-${w}-${t}.png`) })
      }
    }
  } finally {
    await app.close()
    rmSync(fake, { recursive: true, force: true })
  }
})
