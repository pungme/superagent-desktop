import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync } from 'fs'
import { tmpdir } from 'os'

/**
 * #133 "Platform security audit" read Waiting while nine sub-agents worked (2026-11-30). On a COPY
 * of the user's real stores (COVE_PERF_DATA): the agent's turn ends with nine sub-agents live, and
 * its card must say Working; the other Waiting cards say what they wait on. Opt-in;
 * SUBAGENT_SHOTS=<folder> saves the pictures (light and dark). The real data is never touched.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.SUBAGENT_SHOTS
const CHAT = process.env.SUBAGENT_CHAT ?? '64dec05b-2121-4ae3-bcca-387a10d21803'
const PROJECT = process.env.STATES_PROJECT ?? 'wepush'

// A turn: init, nine background sub-agents, a few words, then `result` (the turn ends); the
// sub-agents stay live (no further event) and the process stays up.
const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
let buf = ''
process.stdin.on('data', (d) => {
  buf += d
  let i
  while ((i = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1)
    if (!line.trim()) continue
    out({ type: 'system', subtype: 'init', session_id: 'e2e-session', model: 'x', tools: [], slash_commands: [] })
    out({ type: 'system', subtype: 'background_tasks_changed', tasks: Array.from({ length: 9 }, (_, n) => ({ task_id: 't' + n, task_type: 'local_agent', description: 'auditor ' + n })) })
    out({ type: 'assistant', message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: "Understood. I'm favouring thoroughness over speed. Nine auditors are running." }] } })
    out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', session_id: 'e2e-session', total_cost_usd: 0, usage: {} })
  }
})
setTimeout(() => process.exit(0), 150_000)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and SUBAGENT_SHOTS')

test('real data: sub-agents running → Working, never Waiting', async () => {
  test.setTimeout(240_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-sa-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: { ...process.env, COVE_USER_DATA: DATA!, COVE_E2E_CLAUDE_BIN: join(fake, 'claude'), NODE_ENV: 'production' }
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

    const read = (): Promise<{ id: string; title: string; state: string; why: string }[]> =>
      page.evaluate(async (name) => {
        const tree = await window.cove.storeTree()
        const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!
        const st = (await window.cove.conductorGet(w.id))!
        return st.sessions
          .filter((s) => s.status !== 'closed')
          .map((s) => ({ id: s.chatId, title: s.title, state: String(s.state), why: s.stateWhy ?? '' }))
      }, PROJECT)

    const before = await read()
    console.log('BEFORE', JSON.stringify(before.find((s) => s.id === CHAT)))
    expect(before.length).toBeGreaterThanOrEqual(10)

    await page.evaluate((id) => window.cove.conductorSend(id, 'continue'), CHAT)
    await expect
      .poll(async () => (await read()).find((s) => s.id === CHAT)?.state, { timeout: 30_000 })
      .toBe('working')
    const after = await read()
    for (const s of after) console.log(`STATE ${s.state.padEnd(9)} ${s.title.slice(0, 40).padEnd(40)} ${s.why}`)
    // Nothing that runs is Waiting; every Waiting card says what it waits on.
    expect(after.find((s) => s.id === CHAT)!.why).toBe('9 sub-agents running')
    for (const s of after) if (s.state === 'waiting') expect(s.why, s.title).not.toBe('')

    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    await page.waitForTimeout(1200)
    const card = panel.locator(`[data-testid=conductor-session][data-chat="${CHAT}"]`)
    await expect(card).toHaveAttribute('data-state', 'working')
    console.log('PILLS', JSON.stringify(await panel.getByTestId('conductor-pill').allTextContents()))
    for (const t of await panel.locator('[data-state=waiting] [data-testid=conductor-pill]').allTextContents())
      expect(t.trim(), 'a bare Waiting chip').not.toBe('Waiting')
    const waits = panel.locator('[data-testid=conductor-session][data-state=waiting]')
    mkdirSync(OUT!, { recursive: true })
    const theme = (dark: boolean): Promise<void> =>
      page.evaluate((d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'), dark)
    for (const dark of [false, true]) {
      const t = dark ? 'dark' : 'light'
      await theme(dark)
      await page.waitForTimeout(300)
      await card.scrollIntoViewIfNeeded()
      await card.screenshot({ path: join(OUT!, `subagents-card-${t}.png`) })
      if (await waits.count()) {
        await waits.first().scrollIntoViewIfNeeded()
        await waits.first().screenshot({ path: join(OUT!, `waiting-card-${t}.png`) })
      }
      await page.screenshot({ path: join(OUT!, `subagents-list-${t}.png`) })
    }
  } finally {
    await app.close()
  }
})
