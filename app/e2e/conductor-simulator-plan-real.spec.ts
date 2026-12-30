import { test, expect, _electron as electron } from '@playwright/test'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { holdLines, holdsFor } from '../src/shared/sim-handoff'
import { simulatorPlanLines } from '../src/shared/conductor-simulator'

// Rendering/integration check only: the stand-in agent does not prove LLM compliance or build iOS.
const DATA = process.env.COVE_PERF_DATA
const SHOTS = process.env.SIM_PLAN_SHOTS
test.skip(!DATA || !SHOTS, 'set COVE_PERF_DATA and SIM_PLAN_SHOTS')

test('real copied Conductor: simulator queue words in light and dark, with a running stand-in', async () => {
  test.setTimeout(120_000)
  const dir = mkdtempSync(join(tmpdir(), 'cove-sim-plan-'))
  const data = join(dir, 'data')
  mkdirSync(data)
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  execFileSync('/usr/bin/sqlite3', [
    join(data, 'cove.db'),
    "INSERT OR REPLACE INTO kv(key,value) SELECT 'space.active',spaceId FROM workspaces WHERE name='wepush'; UPDATE workspaces SET archivedAt=NULL WHERE name='wepush'; UPDATE chats SET provider='claude',claudeSessionId=NULL;"
  ])
  const count = Number(
    execFileSync(
      '/usr/bin/sqlite3',
      [join(data, 'transcripts.sqlite'), 'select count(*) from transcript_items'],
      { encoding: 'utf8' }
    ).trim()
  )
  expect(count).toBeGreaterThan(2000)
  const fake = join(dir, 'claude')
  writeFileSync(
    fake,
    `#!${process.execPath}
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') { console.log(JSON.stringify({loggedIn:true,email:'test@example.com',subscriptionType:'max'})); process.exit(0) }
if (args[0] === 'mcp' || args[0] === 'update' || args.includes('text')) process.exit(0)
let started = false
process.stdin.on('data', () => {
  if (started) return
  started = true
  process.stdout.write(JSON.stringify({type:'system',subtype:'init',session_id:'sim-plan',model:'test',tools:[]})+'\\n')
  process.stdout.write(JSON.stringify({type:'assistant',message:{id:'live',role:'assistant',content:[{type:'text',text:'Checking the queue with a stand-in agent.'}]}})+'\\n')
})
setInterval(() => {}, 1000)
`
  )
  chmodSync(fake, 0o755)
  const entry = join(__dirname, '..', 'out', 'main', 'sim-plan-quiet.cjs')
  // findBinary consults installed CLI paths before PATH. Fence those too, before the app loads.
  writeFileSync(
    entry,
    `
const cp = require('node:child_process')
for (const name of ['spawn', 'execFile', 'execFileSync', 'spawnSync']) {
  const original = cp[name]
  cp[name] = function (file, ...args) {
    if (/(^|\\/)(codex|claude|agy)$/.test(String(file))) file = process.env.COVE_E2E_CLAUDE_BIN
    return original.call(this, file, ...args)
  }
}
` + readFileSync(join(__dirname, 'quiet-launch.cjs'), 'utf8')
  )
  const app = await electron.launch({
    args: [entry, '--use-mock-keychain', '--password-store=basic'],
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      COVE_USER_DATA: data,
      COVE_E2E_QUIET: '1',
      COVE_E2E_CLAUDE_BIN: fake,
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
      BrowserWindow.getAllWindows()[0].setSize(1440, 1000)
      return true
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 30_000 })
    // Two projects in one line: the wepush Conductor reads its own agents by name, the other one's not.
    const mine: Record<string, string> = { h: '#901 Checkout checks', a: '#902 Search', b: '#903 Profile' }
    const holds = holdsFor(
      [{ device: 'iPhone 17', holder: 'h', kind: 'testing', booted: true, waiting: ['a', 'other', 'b'] }],
      (c) => (mine[c] ? { name: mine[c], own: true } : null)
    )
    const reply = [...holdLines(holds), ...simulatorPlanLines(holds)].join('\n\n')
    const found = await page.evaluate(async (text) => {
      const ws = (await window.cove.storeTree())
        .flatMap((g) => g.workspaces)
        .find((w) => w.name === 'wepush')!
      const st = (await window.cove.conductorGet(ws.id))!
      const agent = st.sessions.find((s) => s.status !== 'closed')!
      const history = JSON.parse((await window.cove.chatLoad(st.chatId)) ?? '[]')
      history.push(
        {
          kind: 'msg',
          msg: {
            id: 'sim-plan-question',
            role: 'user',
            text: 'Is there anything we can optimise to make simulator testing faster?'
          }
        },
        { kind: 'msg', msg: { id: 'sim-plan-reply', role: 'assistant', text } }
      )
      window.cove.chatSave(st.chatId, JSON.stringify(history))
      await window.cove.chatUpdate(agent.chatId, { provider: 'claude', claudeSessionId: null })
      return { workspace: ws.id, agent: agent.chatId, agents: st.sessions.length }
    }, reply)
    expect(found.agents).toBeGreaterThanOrEqual(17)
    await page.reload()
    await page
      .getByTestId('sidebar-conductor-row')
      .filter({ hasText: 'wepush' })
      .first()
      .locator('.sidebar-conductor-name')
      .click()
    await page.evaluate(
      (id) => window.cove.conductorSend(id, 'Check the stand-in queue.'),
      found.agent
    )
    await expect
      .poll(() =>
        page.evaluate(
          async ({ workspace, agent }) =>
            (await window.cove.conductorGet(workspace))?.sessions.find((s) => s.chatId === agent)
              ?.state,
          found
        )
      )
      .toBe('working')
    const result = page
      .locator('.easy-assistant:visible')
      .filter({ hasText: '3 waiting; next is #902 Search' })
      .last()
    await result.scrollIntoViewIfNeeded()
    await expect(result).toContainText('held by #901 Checkout checks (running a test)')
    await expect(result).toContainText('next: #902 Search')
    await expect(result).toContainText('2 are yours (#902 Search, #903 Profile)')
    await expect(result).toContainText("another project's agent")
    await expect(result).toContainText('hold no other work')
    mkdirSync(SHOTS!, { recursive: true })
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
      await page.waitForTimeout(300)
      await page.screenshot({ path: join(SHOTS!, `${theme}.png`) })
    }
    console.log(
      JSON.stringify({
        copiedEvents: count,
        projectAgents: found.agents,
        queueWaiters: 3,
        next: '#902 Search',
        standIn: 'working'
      })
    )
  } finally {
    await app.close()
  }
})
