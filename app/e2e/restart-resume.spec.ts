import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { execFileSync } from 'child_process'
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
import { NO_KEYCHAIN } from './stand-in'

/**
 * Superagent quits while agents are mid-turn, and starts again (main/restart-resume.ts): every
 * agent whose turn the quit cut is sent on with "Continue from where you stopped", one that was set
 * Later by hand and one that had finished are left alone, and an older build's update note is still
 * honoured. A stand-in `claude` hangs on "HANG" tasks (a turn that never ends until the app quits).
 */
const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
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
    fs.appendFileSync(process.env.FAKE_LOG, text + '\\n---\\n')
    if (text.includes('Superagent restarted')) {
      say('Picked it up again and finished the fix.\\n\\nDONE')
      out({ type: 'result', subtype: 'success', is_error: false, result: 'done' })
    } else if (text.includes('HANG')) {
      say('Starting on it. Checking the files now.')
      // ...and the turn never ends: the app quits under it.
    } else {
      say('Fixed it, nothing else to do.\\n\\nDONE')
      out({ type: 'result', subtype: 'success', is_error: false, result: 'done' })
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

type Row = { chatId: string; title: string; state?: string; stateWhy?: string }

test('agents cut mid-turn by a quit carry on after the restart; finished and Later ones do not', async () => {
  test.setTimeout(180_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-restart-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-restart-proj-'))
  const fake = mkdtempSync(join(tmpdir(), 'cove-restart-cli-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-restart-home-'))
  const log = join(fake, 'messages.log')
  const urlFile = join(data, 'mcp-url.txt')
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  writeFileSync(join(proj, 'README.md'), '# e2e\n')
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const said = (): string => (existsSync(log) ? readFileSync(log, 'utf8') : '')
  const launch = (): ReturnType<typeof electron.launch> =>
    electron.launch({
      args: [...NO_KEYCHAIN, join(__dirname, '..', 'out', 'main', 'index.js')],
      env: {
        ...process.env,
        COVE_USER_DATA: data,
        COVE_E2E_PROJECT: proj,
        COVE_E2E_MCP_URL_FILE: urlFile,
        COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
        FAKE_LOG: log,
        HOME: home,
        NODE_ENV: 'production'
      }
    })
  const rows = (page: Page): Promise<Row[]> =>
    page.evaluate(async (id) => (await window.cove.conductorGet(id))!.sessions as Row[], wsId)
  const rowOf = async (page: Page, title: string): Promise<Row | undefined> =>
    (await rows(page)).find((r) => r.title === title)
  try {
    let app = await launch()
    let page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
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

    await tool('conductor_spawn_session', {
      task: 'HANG fix the header on every page.',
      title: 'Fix header'
    })
    await tool('conductor_spawn_session', {
      task: 'HANG tidy the footer links.',
      title: 'Tidy footer'
    })
    await tool('conductor_spawn_session', { task: 'Rename the about page.', title: 'Rename about' })
    // Two mid-turn, one finished.
    for (const t of ['Fix header', 'Tidy footer'])
      await expect
        .poll(async () => (await rowOf(page, t))?.state, { timeout: 30_000 })
        .toBe('working')
    await expect
      .poll(async () => (await rowOf(page, 'Rename about'))?.state, { timeout: 30_000 })
      .toBe('done')
    // The person sets one Later by hand while it runs: that one stays put after the restart.
    const footer = (await rowOf(page, 'Tidy footer'))!
    await page.evaluate(
      ([ws, id]) => window.cove.conductorMark(ws, id, 'later', 'after the release'),
      [wsId, footer.chatId] as const
    )
    expect(said()).not.toContain('Superagent restarted')

    // Quit mid-turn.
    await app.close()

    app = await launch()
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.waitForSelector('.sidebar', { timeout: 20_000 })
    // The header agent is told to carry on, once, and finishes.
    await expect
      .poll(said, { timeout: 60_000 })
      .toContain('[Conductor] Continue from where you stopped: Superagent restarted')
    await expect
      .poll(async () => (await rowOf(page, 'Fix header'))?.state, { timeout: 30_000 })
      .toBe('done')
    await page.waitForTimeout(12_000)
    expect(said().match(/Superagent restarted/g)).toHaveLength(1)
    // Later stays Later, the finished one stays Done; neither was sent anything.
    expect((await rowOf(page, 'Tidy footer'))?.state).toBe('later')
    expect((await rowOf(page, 'Rename about'))?.state).toBe('done')
    // The Main chat was not mid-turn: it was not woken either.
    expect(said()).not.toMatch(/\[Superagent\] Continue from where you stopped/)

    // A crash or force quit: no quit handler runs, the last note written while it worked counts.
    mcpUrl = readFileSync(urlFile, 'utf8')
    await tool('conductor_spawn_session', { task: 'HANG fix the login form.', title: 'Login form' })
    await expect
      .poll(async () => (await rowOf(page, 'Login form'))?.state, { timeout: 30_000 })
      .toBe('working')
    // The note is written a second after its turn started.
    await page.waitForTimeout(2_500)
    app.process().kill('SIGKILL')
    await new Promise((r) => setTimeout(r, 1_000))
    app = await launch()
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.waitForSelector('.sidebar', { timeout: 20_000 })
    await expect
      .poll(
        () =>
          said().match(/\[Conductor\] Continue from where you stopped: Superagent restarted/g)
            ?.length ?? 0,
        {
          timeout: 60_000
        }
      )
      .toBe(2)
    await expect
      .poll(async () => (await rowOf(page, 'Login form'))?.state, { timeout: 30_000 })
      .toBe('done')

    // An older build's "Restart to update" note is still honoured for a plain chat.
    const chatId = await page.evaluate(async () => {
      const tree = await window.cove.storeTree()
      const ws = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!
      const id = await window.cove.chatCreate(ws.id)
      return id
    })
    expect(chatId).toBeTruthy()
    await app.close()
    // Main owns that key, so a window can no longer write it (shared/kv-owned.ts): into the test's store.
    execFileSync('/usr/bin/sqlite3', [
      join(data, 'cove.db'),
      `INSERT OR REPLACE INTO kv (key, value) VALUES ('resumeAfterUpdate', '${JSON.stringify({ at: Date.now(), chatIds: [chatId, 'gone-chat'] })}')`
    ])
    app = await launch()
    page = await app.firstWindow()
    await expect
      .poll(said, { timeout: 60_000 })
      .toContain('[Superagent] Continue from where you stopped: Superagent restarted')
    expect(said().match(/\[Superagent\] Continue from where you stopped/g)).toHaveLength(1)
    await app.close()
  } finally {
    for (const d of [data, proj, fake, home]) rmSync(d, { recursive: true, force: true })
  }
})
