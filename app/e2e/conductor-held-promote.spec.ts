import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * MOFF 2026-12-02 on a busy Mac: a held spawn is started IN PLACE. The Conductor's workaround
 * (spawn a twin with "Start the held brief for #N now", re-send the brief, close #N) is turned
 * into "start #N": no second agent, the brief goes once. Same stand-in `claude` and fake load
 * as conductor-load.spec.ts, whose header follows.
 *
 * The Conductor on a busy Mac, in the real app with a stand-in `claude` and a fake load
 * (COVE_E2E_LOAD: a file holding "<load> <cores>"). A spawn while the Mac is busy is created but held
 * ("Queued: Mac busy" receipt, card and header line, Main's state block names it); once the load
 * drops it starts by itself and the worker gets its brief. A spawn the person wants now starts at
 * once, and that worker's message carries the busy note. SHOTS=1 saves the Conductor view, light and
 * dark, to .superagent/conductor-load/.
 */
let mcpUrl = ''
let wsId = ''
let mainId = ''

async function tool(
  name: string,
  args: Record<string, unknown> = {},
  chat = mainId
): Promise<string> {
  const res = await fetch(
    `${mcpUrl}?ws=${encodeURIComponent(wsId)}&chat=${encodeURIComponent(chat)}`,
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

/** A stand-in `claude`: writes down each message it is given (prefix included), answers in one line. */
const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) { console.log('Header'); process.exit(0) }
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-w', model: 'claude-opus-5-5', tools: [] })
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
    out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Done with that step.' }] } })
    out({ type: 'result', subtype: 'success', is_error: false, result: 'done' })
  }
})
`

test('conductor: a held spawn starts in place, never as a twin', async () => {
  test.setTimeout(120_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-held-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-held-proj-'))
  const fake = mkdtempSync(join(tmpdir(), 'cove-held-cli-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-held-home-'))
  const log = join(fake, 'messages.log')
  const loadFile = join(fake, 'load')
  writeFileSync(loadFile, '89 18')
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  writeFileSync(join(proj, 'README.md'), '# e2e\n')
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const urlFile = join(data, 'mcp-url.txt')
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_PROJECT: proj,
      COVE_E2E_MCP_URL_FILE: urlFile,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      COVE_E2E_LOAD: loadFile,
      FAKE_LOG: log,
      HOME: home,
      NODE_ENV: 'production'
    }
  })
  const said = (): string => (existsSync(log) ? readFileSync(log, 'utf8') : '')
  const count = (s: string, w: string): number => s.split(w).length - 1
  try {
    const page: Page = await app.firstWindow()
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
    const sessions = async (): Promise<{ ticket: number | null; queued?: boolean }[]> =>
      (await page.evaluate((ws) => window.cove.conductorGet(ws), wsId))!.sessions

    // 1. Busy Mac: the spawn is held, and the answer says exactly how to start it anyway.
    const brief = 'TICKETS-BRIEF: 2 Saturday tickets for a guest, in one order.'
    const held = await tool('conductor_spawn_session', { task: brief, title: '2 Saturday tickets' })
    expect(held).toMatch(/^Queued: Mac busy: load [\d.]+ on \d+ cores(, \d+ ahead of it)?\. #101/)
    expect(held).toContain('conductor_start_held with ticket 101')
    expect(held).toContain('Never spawn a second agent')
    expect(said()).not.toContain('TICKETS-BRIEF')

    // 2. The same spawn again without now: no twin, still held.
    const again = await tool('conductor_spawn_session', {
      task: brief,
      title: '2 Saturday tickets'
    })
    expect(again).toMatch(/^Queued: no new session started\. This is #101/)
    expect((await sessions()).map((s) => s.ticket)).toEqual([101])

    // 3. What the Conductor did in MOFF: a twin with a stub brief and now: true. It starts #101 itself.
    const twin = await tool('conductor_spawn_session', {
      task: '(Start the held brief for #101 now: same task as already queued.)',
      title: '2 Saturday tickets',
      now: true
    })
    expect(twin).toMatch(/^Started #101 .*the held agent itself/)
    await expect.poll(said).toContain('TICKETS-BRIEF')
    expect(count(said(), 'TICKETS-BRIEF')).toBe(1)
    expect(said()).not.toContain('Start the held brief')
    const after = await sessions()
    expect(after.map((s) => s.ticket)).toEqual([101])
    expect(after[0].queued).toBeFalsy()

    // 4. A stub for an agent that is not held is refused (no agent made).
    const stale = await tool('conductor_spawn_session', {
      task: 'Start the held brief for #101 now.',
      title: 'whatever',
      now: true
    })
    expect(stale).toContain('#101 is not held')
    expect((await sessions()).map((s) => s.ticket)).toEqual([101])

    // 5. conductor_start_held on another held agent starts it with its own brief.
    const held2 = await tool('conductor_spawn_session', {
      task: 'PRICING-BRIEF: redo pricing.',
      title: 'Pricing page'
    })
    expect(held2).toMatch(/^Queued: Mac busy: load [\d.]+ on \d+ cores(, \d+ ahead of it)?\. #102/)
    expect(await tool('conductor_start_held', { ticket: 102 })).toMatch(/^Started #102 /)
    await expect.poll(said).toContain('PRICING-BRIEF')
    expect(await tool('conductor_start_held', { ticket: 102 })).toContain('is not held')
    expect((await sessions()).map((s) => s.ticket).sort()).toEqual([101, 102])
  } finally {
    await app.close()
  }
})
