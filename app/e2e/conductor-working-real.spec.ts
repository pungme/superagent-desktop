import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync } from 'fs'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'

/**
 * #133 "Platform security audit" read Waiting while nine sub-agents worked (2026-11-30). On a COPY
 * of the user's real stores (COVE_PERF_DATA): the agent's turn ends with nine sub-agents live, and
 * its card must say Working; the other Waiting cards say what they wait on. Opt-in;
 * WORKING_SHOTS=<folder> saves the pictures (light and dark). The real data is never touched.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.WORKING_SHOTS
const CHAT = process.env.SUBAGENT_CHAT ?? '64dec05b-2121-4ae3-bcca-387a10d21803'
const PROJECT = process.env.STATES_PROJECT ?? 'wepush'

// Real transport transitions: parent turn, two live children after result, then zero children.
const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (args[0] === 'mcp' || args[0] === 'update') process.exit(0)
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
let started = false, phase = ''
process.stdin.on('data', () => {
  if (started) return
  started = true
  out({ type: 'system', subtype: 'init', session_id: 'e2e-session', model: 'x', tools: [] })
  out({ type: 'assistant', message: { id: 'working', role: 'assistant', content: [{ type: 'text', text: 'Continuing the security audit.' }] } })
})
setInterval(() => {
  if (!started) return
  const next = fs.readFileSync(process.env.WORKING_PHASE, 'utf8').trim()
  if (next === phase) return
  phase = next
  if (phase === 'children') {
    out({ type: 'system', subtype: 'background_tasks_changed', tasks: [
      { task_id: 'backend', task_type: 'local_agent', description: 'backend services' },
      { task_id: 'secrets', task_type: 'local_agent', description: 'secrets/deps' }
    ] })
    out({ type: 'assistant', message: { id: 'children', role: 'assistant', content: [{ type: 'text', text: 'Seven auditors are done; two are still running.\\n\\nWAITING ON 2 audit agents (backend services, secrets/deps)' }] } })
    out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', usage: {} })
  }
  if (phase === 'finished') out({ type: 'system', subtype: 'background_tasks_changed', tasks: [] })
}, 100)
setTimeout(() => process.exit(0), 180_000)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and WORKING_SHOTS')

test('real data: live line, opened header, card and fleet agree with actual activity', async () => {
  test.setTimeout(240_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-sa-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const data = join(fake, 'data')
  mkdirSync(data)
  for (const name of ['cove.db', 'transcripts.sqlite'])
    execFileSync('/bin/cp', ['-c', join(DATA!, name), join(data, name)])
  const phase = join(fake, 'phase')
  writeFileSync(phase, 'parent')
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      WORKING_PHASE: phase,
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

    const read = (): Promise<
      { id: string; title: string; state: string; status: string; why: string }[]
    > =>
      page.evaluate(async (name) => {
        const tree = await window.cove.storeTree()
        const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!
        const st = (await window.cove.conductorGet(w.id))!
        return st.sessions
          .filter((s) => s.status !== 'closed')
          .map((s) => ({
            id: s.chatId,
            title: s.title,
            status: s.status,
            state: String(s.state),
            why: s.stateWhy ?? ''
          }))
      }, PROJECT)

    const before = await read()
    console.log('BEFORE', JSON.stringify(before.find((s) => s.id === CHAT)))
    expect(before.length).toBeGreaterThanOrEqual(10)
    const allAgents = Number(
      execFileSync(
        '/usr/bin/sqlite3',
        [join(data, 'cove.db'), 'select count(*) from chats where conductorParentId is not null'],
        { encoding: 'utf8' }
      ).trim()
    )
    expect(allAgents).toBeGreaterThanOrEqual(17)
    console.log('REAL DATA', { allAgents, projectAgents: before.length })

    await page.evaluate((id) => window.cove.conductorSend(id, 'continue'), CHAT)
    await expect
      .poll(async () => (await read()).find((s) => s.id === CHAT)?.state, { timeout: 30_000 })
      .toBe('working')
    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    await page.waitForTimeout(1200)
    const card = panel.locator(`[data-testid=conductor-session][data-chat="${CHAT}"]`)
    await expect(card).toHaveAttribute('data-state', 'working')
    await card.locator('.cr-open').click()
    const inspector = page.locator(`[data-testid=conductor-inspector][data-chat="${CHAT}"]`)
    await expect(inspector).toBeVisible()
    const header = page.locator('[data-testid=agent-header]:visible [data-testid=agent-status]')
    const live = page.locator('.easy-thinking:visible')
    mkdirSync(OUT!, { recursive: true })
    const capture = async (phase: string): Promise<void> => {
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
        await page
          .locator('.easy-scroll:visible')
          .last()
          .evaluate((el) => el.scrollTo({ top: el.scrollHeight }))
        await page.waitForTimeout(350)
        await page.screenshot({ path: join(OUT!, `${phase}-${theme}.png`) })
        await inspector.screenshot({ path: join(OUT!, `${phase}-crop-${theme}.png`) })
      }
    }
    await expect(header).toHaveText('Working')
    await expect(live).toContainText(/Working \d+s/)
    expect((await read()).find((s) => s.id === CHAT)?.state).toBe('working')
    await capture('turn-running')
    writeFileSync(phase, 'children')
    await expect(header).toHaveText('Working · 2 sub-agents running')
    await expect(live).toContainText('Working · 2 sub-agents running')
    expect((await read()).find((s) => s.id === CHAT)?.state).toBe('working')
    await expect(
      page.locator('[data-testid=fleet-group]:visible').filter({ hasText: 'working' }).first()
    ).toBeVisible()
    const overview = await page.evaluate(() => window.cove.conductorOverview())
    const project = overview.find(
      (w) => w.name === PROJECT || w.agents?.some((a) => a.chatId === CHAT)
    )
    expect(project?.working).toBe((await read()).filter((s) => s.state === 'working').length)
    expect(project?.agents?.find((a) => a.chatId === CHAT)?.state).toBe('working')
    expect((await read()).find((s) => s.id === CHAT)?.status).toBe('working')
    await capture('children-running')
    await page.getByRole('button', { name: 'Back to all agents', exact: true }).click()
    await expect(card).toHaveAttribute('data-state', 'working')
    await expect(card.getByTestId('conductor-pill')).toHaveText('Working · 2 sub-agents running')
    await card.locator('.cr-open').click()
    await expect(header).toHaveText('Working · 2 sub-agents running')
    writeFileSync(phase, 'finished')
    await expect.poll(async () => (await read()).find((s) => s.id === CHAT)?.state).toBe('waiting')
    await expect(header).toContainText('Waiting')
    await expect(live).toHaveCount(0)
    await capture('children-finished')
  } finally {
    await app.close()
  }
})
