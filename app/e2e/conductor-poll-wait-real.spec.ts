import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync } from 'fs'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'

/**
 * WD-549 (2026-12-16, "it is so stupid here"): an agent that had submitted to both stores and only
 * polled Apple every 20 minutes in a background loop read "Working", and a Done mark went back to
 * Working because of the loop. On a COPY of the real stores (COVE_PERF_DATA): a stand-in agent ends
 * its turn with a 20-minute poll loop live. Its card must read Waiting with the reason; marked Done
 * it must stay Done (saying the check goes on), also when the loop's task list comes again.
 * POLL_SHOTS=<dir> saves the card and the list, light and dark; POLL_TAG names them;
 * COVE_APP_OUT=<old out> + POLL_EXPECT=0 records an old build. The real data is never touched.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.POLL_SHOTS
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const TAG = process.env.POLL_TAG ?? 'after'
const EXPECT = process.env.POLL_EXPECT !== '0'
const PROJECT = process.env.POLL_PROJECT ?? 'superagent'
const TICKET = Number(process.env.POLL_TICKET ?? 487)

const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (args[0] === 'mcp' || args[0] === 'update') process.exit(0)
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
let started = false, phase = ''
const loop = { task_id: 'bpoll1', task_type: 'local_bash', description: 'Poll iOS review state every 20 min until it changes' }
process.stdin.on('data', () => {
  if (started) return
  started = true
  out({ type: 'system', subtype: 'init', session_id: 'e2e-session', model: 'x', tools: [] })
  out({ type: 'assistant', message: { id: 'm1', role: 'assistant', content: [
    { type: 'text', text: "Still waiting. I'll switch to a background loop that checks every 20 minutes:" },
    { type: 'tool_use', id: 'tu-poll', name: 'Bash', input: { command: 'cd asc && for i in 1 2 3 4 5; do sleep 1200; python3 poll.py; done', run_in_background: true, description: loop.description } }
  ] } })
  out({ type: 'system', subtype: 'task_started', tool_use_id: 'tu-poll', ...loop })
  out({ type: 'system', subtype: 'background_tasks_changed', tasks: [loop] })
  out({ type: 'assistant', message: { id: 'm2', role: 'assistant', content: [{ type: 'text', text: "iOS build 253 is still Waiting for Review. I'm checking every 20 minutes and will tell you once it's approved.\\n\\nWAITING ON Apple review" }] } })
  out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', usage: {} })
})
setInterval(() => {
  if (!started) return
  const next = fs.readFileSync(process.env.POLL_PHASE, 'utf8').trim()
  if (next === phase) return
  phase = next
  // The loop fires: the CLI lists it again (still live).
  if (phase === 'fire') out({ type: 'system', subtype: 'background_tasks_changed', tasks: [loop] })
}, 100)
setTimeout(() => process.exit(0), 240_000)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and POLL_SHOTS')

test('real data: an agent that only polls Apple is Waiting, and a Done mark holds', async () => {
  test.setTimeout(240_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-poll-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const data = join(fake, 'data')
  mkdirSync(data)
  for (const name of ['cove.db', 'transcripts.sqlite'])
    execFileSync('/bin/cp', ['-c', join(DATA!, name), join(data, name)])
  const phase = join(fake, 'phase')
  writeFileSync(phase, 'poll')
  const app = await electron.launch({
    args: [join(APP_OUT, 'main', 'quiet.cjs'), '--use-mock-keychain', '--password-store=basic'],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: data,
      POLL_PHASE: phase,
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
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })

    const ws: string = await page.evaluate(async (name) => {
      const tree = await window.cove.storeTree()
      return tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!.id
    }, PROJECT)
    const read = (): Promise<{ id: string; ticket?: number; state: string; why: string }[]> =>
      page.evaluate(async (w) => {
        const st = (await window.cove.conductorGet(w))!
        return st.sessions
          .filter((s) => s.status !== 'closed')
          .map((s) => ({ id: s.chatId, ticket: s.ticket, state: String(s.state), why: s.stateWhy ?? '' }))
      }, ws)
    const all = await read()
    const chat = all.find((s) => s.ticket === TICKET)!.id
    console.log('REAL DATA', { project: PROJECT, openAgents: all.length, agent: TICKET })
    expect(all.length).toBeGreaterThanOrEqual(17)
    const me = async (): Promise<{ state: string; why: string } | undefined> => (await read()).find((s) => s.id === chat)

    await page.evaluate((id) => window.cove.conductorSend(id, 'check Apple again'), chat)
    // The turn ends with only the poll loop live.
    await expect.poll(async () => (await me())?.why, { timeout: 30_000 }).not.toBe('')
    await page.waitForTimeout(2500)
    const afterTurn = await me()
    console.log(TAG, 'AFTER TURN', JSON.stringify(afterTurn))

    const rows = page.getByTestId('sidebar-conductor-row')
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    await page.waitForTimeout(1500)
    const card = panel.locator(`[data-testid=conductor-session][data-chat="${chat}"]`)
    mkdirSync(OUT!, { recursive: true })
    const capture = async (step: string): Promise<void> => {
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
        await card.scrollIntoViewIfNeeded()
        await card.hover()
        await page.waitForTimeout(700)
        await card.screenshot({ path: join(OUT!, `${TAG}-${step}-card-${theme}.png`) })
        await page.mouse.move(5, 5)
        await page.waitForTimeout(500)
        await panel.screenshot({ path: join(OUT!, `${TAG}-${step}-list-${theme}.png`) })
      }
    }
    await capture('polling')
    if (EXPECT) {
      expect(afterTurn).toMatchObject({ state: 'waiting', why: 'Apple review, checks every 20 min' })
      await expect(card).toHaveAttribute('data-state', 'waiting')
      await expect(card).toContainText('Apple review')
    }

    // The Conductor marks it Done (as on 2026-12-16), then the loop fires.
    await page.evaluate(({ w, id }) => window.cove.conductorMark(w, id, 'done'), { w: ws, id: chat })
    await page.waitForTimeout(800)
    writeFileSync(phase, 'fire')
    await page.waitForTimeout(1500)
    const marked = await me()
    console.log(TAG, 'MARKED DONE + LOOP FIRED', JSON.stringify(marked))
    await capture('marked-done')
    if (EXPECT) {
      expect(marked).toMatchObject({ state: 'done', why: 'still checks Apple review every 20 min' })
      await expect(card).toHaveAttribute('data-state', 'done')
    }
  } finally {
    await app.close()
  }
})
