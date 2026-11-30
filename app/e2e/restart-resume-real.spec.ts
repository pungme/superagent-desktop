import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { join } from 'path'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  chmodSync,
  rmSync
} from 'fs'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'

/**
 * On a COPY of the user's real stores (COVE_PERF_DATA, never touched): a real Conductor agent is
 * sent on and is mid-turn when Superagent quits; after the relaunch it is resumed by itself and its
 * card says Working again. Prints what the restart resume did with every agent (agents.log).
 * RESTART_SHOTS=<folder> saves the card before the quit and after the relaunch.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.RESTART_SHOTS
const PROJECT = process.env.RESTART_PROJECT ?? 'superagent'

const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (args[0] === 'mcp' || args[0] === 'update') process.exit(0)
if (args.includes('text')) { console.log('Header'); process.exit(0) }
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-' + Math.random().toString(36).slice(2), model: 'claude-opus-5-5', tools: [] })
const say = (t) => out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: t }] } })
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
    let msg; try { msg = JSON.parse(line) } catch { continue }
    if (msg.type !== 'user') continue
    const text = typeof msg.message.content === 'string' ? msg.message.content : msg.message.content.map((p) => p.text || '').join('')
    fs.appendFileSync(process.env.FAKE_LOG, process.cwd() + ' :: ' + text.slice(0, 160).replace(/\\n/g, ' ') + '\\n')
    say('Picking it up. Checking the files now.')
    if (text.includes('Superagent restarted'))
      setTimeout(() => {
        say('Finished where I stopped.\\n\\nDONE')
        out({ type: 'result', subtype: 'success', is_error: false, result: 'done' })
      }, 15000)
  }
})
`

test.skip(!DATA, 'set COVE_PERF_DATA (and RESTART_SHOTS for pictures)')

type Row = { chatId: string; title: string; state?: string; stateWhy?: string; status: string }

test('real data: an agent mid-turn when Superagent quits carries on after the relaunch', async () => {
  test.setTimeout(300_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-restart-real-'))
  const data = join(tmp, 'data')
  const home = join(tmp, 'home')
  mkdirSync(data)
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  for (const name of ['cove.db', 'transcripts.sqlite'])
    execFileSync('/bin/cp', ['-c', join(DATA!, name), join(data, name)])
  writeFileSync(join(tmp, 'claude'), FAKE)
  chmodSync(join(tmp, 'claude'), 0o755)
  const log = join(tmp, 'messages.log')
  if (OUT) mkdirSync(OUT, { recursive: true })
  const launch = async (): Promise<{ app: ElectronApplication; page: Page }> => {
    const app = await electron.launch({
      args: [join(__dirname, '..', 'out', 'main', 'index.js')],
      env: {
        ...process.env,
        COVE_USER_DATA: data,
        COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'),
        FAKE_LOG: log,
        HOME: home,
        NODE_ENV: 'production'
      }
    })
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    return { app, page }
  }
  const read = (page: Page): Promise<Row[]> =>
    page.evaluate(async (name) => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!
      return (await window.cove.conductorGet(w.id))!.sessions as Row[]
    }, PROJECT)
  const shoot = async (page: Page, chatId: string, file: string): Promise<void> => {
    if (!OUT) return
    const rows = page.getByTestId('sidebar-conductor-row')
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    const card = panel.locator(`[data-testid=conductor-session][data-chat="${chatId}"]`)
    await card.scrollIntoViewIfNeeded()
    await page.waitForTimeout(1200)
    await page.screenshot({ path: join(OUT, file) })
  }
  try {
    let { app, page } = await launch()
    const before = await read(page)
    const pick =
      before.find((s) => s.state === 'done' && s.status !== 'closed') ??
      before.find((s) => s.state === 'waiting' && s.status !== 'closed')!
    expect(pick).toBeTruthy()
    console.log('PICKED', JSON.stringify(pick), 'of', before.length, 'agents')
    await page.evaluate(
      (id) => window.cove.conductorSend(id, 'Add the missing tests and run them.'),
      pick.chatId
    )
    await expect
      .poll(async () => (await read(page)).find((s) => s.chatId === pick.chatId)?.state, {
        timeout: 30_000
      })
      .toBe('working')
    await shoot(page, pick.chatId, '1-before-quit.png')
    await app.close()

    ;({ app, page } = await launch())
    await expect
      .poll(() => (existsSync(log) ? readFileSync(log, 'utf8') : ''), { timeout: 90_000 })
      .toContain('Superagent restarted')
    await expect
      .poll(async () => (await read(page)).find((s) => s.chatId === pick.chatId)?.state, {
        timeout: 10_000
      })
      .toBe('working')
    await shoot(page, pick.chatId, '2-after-relaunch-working.png')
    const agentsLog = readFileSync(join(data, 'agents.log'), 'utf8')
      .split('\n')
      .filter((l) => l.includes('restart-resume'))
    console.log('RESTART LOG\n' + agentsLog.join('\n'))
    expect(agentsLog.some((l) => l.includes(`resumed ${pick.chatId.slice(0, 8)}`))).toBe(true)
    const resumedLines = readFileSync(log, 'utf8')
      .split('\n')
      .filter((l) => l.includes('Superagent restarted'))
    console.log('RESUMED MESSAGES', resumedLines.length)
    expect(resumedLines).toHaveLength(1)
    await app.close()
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})
