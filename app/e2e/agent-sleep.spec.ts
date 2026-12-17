import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  chmodSync,
  existsSync,
  readFileSync
} from 'fs'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'

/**
 * Idle agents go to sleep (shared/agent-sleep.ts, companion/reaper.ts): an agent with nothing to do
 * has its `claude` stopped after the idle time (here 4 s, COVE_E2E_SLEEP_MS), its card keeps its
 * state with a quiet "sleeping" hint, and the next message resumes the SAME conversation
 * (`--resume <its session id>`). One that works, or has a background task running, stays awake.
 * SLEEP_SHOTS=<dir> saves the card and the setting in light and dark.
 */
const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) { console.log('Header'); process.exit(0) }
const r = args.indexOf('--resume')
const sid = r >= 0 ? args[r + 1] : 's-' + Math.random().toString(36).slice(2)
fs.appendFileSync(process.env.FAKE_SPAWNS, JSON.stringify({ pid: process.pid, sid, resumed: r >= 0 }) + '\\n')
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5-5', tools: [] })
const say = (t) => out({ type: 'assistant', session_id: sid, message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: t }] } })
const done = () => out({ type: 'result', subtype: 'success', is_error: false, result: 'done', session_id: sid })
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
    let msg; try { msg = JSON.parse(line) } catch { continue }
    if (msg.type !== 'user') continue
    const text = typeof msg.message.content === 'string' ? msg.message.content : msg.message.content.map((p) => p.text || '').join('')
    fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ sid, text: text.slice(0, 200) }) + '\\n')
    if (text.includes('HANG')) {
      say('Starting on it. Running the build now.')
    } else if (text.includes('BGTASK')) {
      out({ type: 'system', subtype: 'background_tasks_changed', session_id: sid, tasks: [{ task_id: 'mon-1', task_type: 'monitor' }] })
      say('Watching the deploy with a Monitor; I will report when it lands.\\n\\nWAITING ON the deploy')
      done()
    } else if (text.includes('BGSHELL')) {
      // A run_in_background Bash call, as the CLI runs it: a zsh sourcing its shell snapshot.
      const snap = require('path').join(require('path').dirname(process.env.FAKE_SPAWNS), 'shell-snapshots', 'snapshot-zsh-e2e.sh')
      fs.mkdirSync(require('path').dirname(snap), { recursive: true }); fs.writeFileSync(snap, '')
      require('child_process').spawn('/bin/zsh', ['-c', 'source ' + snap + ' 2>/dev/null || true && eval "sleep 600" && pwd -P >/dev/null'], { stdio: 'ignore' })
      say('Started the test run in the background; I will look at it when it finishes.\\n\\nWAITING ON the test run')
      done()
    } else if (text.includes('FOLLOWUP')) {
      say('Back on it in the same conversation: added the footer link too.\\n\\nDONE')
      done()
    } else {
      say('Renamed the about page and checked the links.\\n\\nDONE')
      done()
    }
  }
})
`

let mcpUrl = ''
let wsId = ''
let mainId = ''
async function tool(name: string, args: Record<string, unknown> = {}): Promise<string> {
  const res = await fetch(
    `${mcpUrl}?ws=${encodeURIComponent(wsId)}&chat=${encodeURIComponent(mainId)}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream'
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args }
      })
    }
  )
  const text = await res.text()
  const json = text.startsWith('{')
    ? text
    : text
        .split('\n')
        .find((l) => l.startsWith('data: '))!
        .slice(6)
  const msg = JSON.parse(json) as {
    result?: { content: { text?: string }[] }
    error?: { message: string }
  }
  if (msg.error) throw new Error(msg.error.message)
  return msg.result!.content.map((c) => c.text ?? '').join('\n')
}

type Row = { chatId: string; title: string; state?: string; sleeping?: boolean }
type Spawn = { pid: number; sid: string; resumed: boolean }

test('idle agents sleep, keep their state, and wake into the same conversation', async () => {
  test.setTimeout(180_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-sleep-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-sleep-proj-'))
  const fake = mkdtempSync(join(tmpdir(), 'cove-sleep-cli-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-sleep-home-'))
  const log = join(fake, 'messages.log')
  const spawnsFile = join(fake, 'spawns.log')
  const urlFile = join(data, 'mcp-url.txt')
  const shots = process.env.SLEEP_SHOTS
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  writeFileSync(join(proj, 'README.md'), '# e2e\n')
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const lines = <T>(f: string): T[] =>
    existsSync(f)
      ? readFileSync(f, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l) as T)
      : []
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: data,
      COVE_E2E_PROJECT: proj,
      COVE_E2E_MCP_URL_FILE: urlFile,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      COVE_E2E_SLEEP_MS: '4000',
      COVE_E2E_SLEEP_TICK_MS: '1000',
      FAKE_LOG: log,
      FAKE_SPAWNS: spawnsFile,
      HOME: home,
      NODE_ENV: 'production'
    }
  })
  const rows = (page: Page): Promise<Row[]> =>
    page.evaluate(async (id) => (await window.cove.conductorGet(id))!.sessions as Row[], wsId)
  const rowOf = async (page: Page, title: string): Promise<Row | undefined> =>
    (await rows(page)).find((r) => r.title === title)
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 20_000 })
    await expect.poll(() => existsSync(urlFile)).toBe(true)
    mcpUrl = readFileSync(urlFile, 'utf8')
    const made = await page.evaluate(async () => {
      const tree = await window.cove.storeTree()
      const ws = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!
      return { wsId: ws.id, state: await window.cove.conductorEnable(ws.id, []) }
    })
    wsId = made.wsId
    mainId = made.state!.chatId

    await tool('conductor_spawn_session', { task: 'Rename the about page.', title: 'Rename about' })
    await tool('conductor_spawn_session', {
      task: 'HANG build the release notes.',
      title: 'Release notes'
    })
    await tool('conductor_spawn_session', {
      task: 'BGTASK watch the deploy.',
      title: 'Watch deploy'
    })
    await tool('conductor_spawn_session', {
      task: 'BGSHELL run the tests in the background.',
      title: 'Background tests'
    })
    await expect
      .poll(async () => (await rowOf(page, 'Rename about'))?.state, { timeout: 30_000 })
      .toBe('done')
    await expect
      .poll(async () => (await rowOf(page, 'Release notes'))?.state, { timeout: 30_000 })
      .toBe('working')
    // Each agent's first process, found by its task (Main has a process of its own too).
    const spawnOf = (task: string): Spawn | undefined => {
      const first = lines<{ sid: string; text: string }>(log).find((l) => l.text.includes(task))
      return first && lines<Spawn>(spawnsFile).find((s) => s.sid === first.sid)
    }
    await expect
      .poll(() => !!spawnOf('BGTASK') && !!spawnOf('BGSHELL'), { timeout: 30_000 })
      .toBe(true)
    const about = (await rowOf(page, 'Rename about'))!
    const aboutSpawn = spawnOf('Rename the about page')!
    const firstAbout = { sid: aboutSpawn.sid }
    expect(alive(aboutSpawn.pid)).toBe(true)

    // Idle for the set time: its process stops, its card keeps Done and says it sleeps.
    await expect.poll(() => alive(aboutSpawn.pid), { timeout: 30_000 }).toBe(false)
    await expect.poll(async () => (await rowOf(page, 'Rename about'))?.sleeping).toBe(true)
    expect((await rowOf(page, 'Rename about'))?.state).toBe('done')
    expect(readFileSync(join(data, 'agents.log'), 'utf8')).toMatch(/why=asleep: idle 4 s/)

    // The working one and the one with a Monitor running stay awake, well past the idle time.
    await page.waitForTimeout(8_000)
    // ...and so does the one whose backgrounded shell still runs, though the CLI listed no task.
    const others = [spawnOf('HANG')!, spawnOf('BGTASK')!, spawnOf('BGSHELL')!]
    for (const s of others) expect(alive(s.pid), `pid ${s.pid}`).toBe(true)
    expect((await rowOf(page, 'Release notes'))?.sleeping).toBeFalsy()
    expect((await rowOf(page, 'Watch deploy'))?.sleeping).toBeFalsy()
    expect((await rowOf(page, 'Background tests'))?.sleeping).toBeFalsy()

    if (shots) {
      mkdirSync(shots, { recursive: true })
      await page
        .getByTestId('sidebar-conductor-row')
        .first()
        .locator('.sidebar-conductor-name')
        .click()
      const card = page.locator(`[data-testid=conductor-session][data-chat="${about.chatId}"]`)
      await expect(card).toBeVisible({ timeout: 15_000 })
      await expect(card.getByTestId('conductor-sleeping')).toBeVisible()
      for (const dark of [false, true]) {
        await page.evaluate(
          (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
          dark
        )
        await page.waitForTimeout(400)
        await page.screenshot({ path: join(shots, `e2e-panel-${dark ? 'dark' : 'light'}.png`) })
      }
    }

    // A message wakes it: the same conversation is resumed, then the message delivered.
    const ticket = (await page.evaluate(
      async ([w, id]) =>
        (await window.cove.conductorGet(w))!.sessions.find((x) => x.chatId === id)?.ticket,
      [wsId, about.chatId] as const
    ))!
    // `now`: past the Conductor's room check, so the test does not depend on the other two agents.
    await tool('conductor_send_to_session', {
      ticket,
      text: 'FOLLOWUP add the footer link as well.',
      now: true
    })
    await expect
      .poll(
        () =>
          lines<{ sid: string; text: string }>(log).find((l) => l.text.includes('FOLLOWUP'))?.sid,
        {
          timeout: 30_000
        }
      )
      .toBe(firstAbout.sid)
    const woke = lines<Spawn>(spawnsFile).filter((s) => s.sid === firstAbout.sid)
    expect(woke).toHaveLength(2)
    expect(woke[1].resumed).toBe(true)
    await expect
      .poll(async () => (await rowOf(page, 'Rename about'))?.sleeping, { timeout: 15_000 })
      .toBeFalsy()
    await expect
      .poll(async () => (await rowOf(page, 'Rename about'))?.state, { timeout: 30_000 })
      .toBe('done')
    // And it sleeps again once idle.
    await expect.poll(() => alive(woke[1].pid), { timeout: 30_000 }).toBe(false)

    if (shots) {
      await page.evaluate(() =>
        window.dispatchEvent(
          new CustomEvent('cove:open-settings', { detail: { section: 'advanced' } })
        )
      )
      const ctl = page.getByTestId('settings-agent-sleep')
      await expect(ctl).toBeVisible({ timeout: 10_000 })
      await ctl.scrollIntoViewIfNeeded()
      for (const dark of [false, true]) {
        await page.evaluate(
          (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
          dark
        )
        await page.waitForTimeout(400)
        await page.screenshot({ path: join(shots, `e2e-settings-${dark ? 'dark' : 'light'}.png`) })
      }
    }
  } finally {
    await app.close().catch(() => undefined)
    // The backgrounded shell of the BGSHELL agent, if anything left it running.
    try {
      execFileSync('/usr/bin/pkill', ['-f', join(fake, 'shell-snapshots')])
    } catch {
      // none left
    }
    for (const d of [data, proj, fake, home]) rmSync(d, { recursive: true, force: true })
  }
})
