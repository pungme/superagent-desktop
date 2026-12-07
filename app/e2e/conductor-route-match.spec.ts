import { test, expect, _electron as electron, type Page } from '@playwright/test'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Superagent routes a spawn itself (shared/route-match.ts, 2026-12-07: "sometimes its clearly the
 * same session but it creates a new agent instead"). In the real app with a stand-in `claude`:
 * the person types "can u check wd 431" while Main's turn is open (the stand-in holds a turn whose
 * message says HOLDTURN, as a real Main is mid-turn when it spawns), and a spawn for it under another
 * title goes to WD-431's agent as a send; a finished agent is reopened; a close title is refused with
 * the candidate, a re-spawn under a third title is still refused, and newTopic starts it.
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
    if (text.includes('HOLDTURN')) continue
    out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Done with that step.' }] } })
    out({ type: 'result', subtype: 'success', is_error: false, result: 'done' })
  }
})
`

test('conductor: a follow-up spawn goes to the agent that has the work', async () => {
  test.setTimeout(150_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-route-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-route-proj-'))
  const fake = mkdtempSync(join(tmpdir(), 'cove-route-cli-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-route-home-'))
  const log = join(fake, 'messages.log')
  const loadFile = join(fake, 'load')
  writeFileSync(loadFile, '1 18')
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
    const sessions = async (): Promise<
      { ticket: number | null; status: string; title: string }[]
    > => (await page.evaluate((ws) => window.cove.conductorGet(ws), wsId))!.sessions

    // Two agents with work of their own.
    expect(
      await tool('conductor_spawn_session', {
        task: 'WD-431: fix the short-link SSRF.',
        title: 'WD-431 Short-link SSRF fix'
      })
    ).toMatch(/^Started WD-431/)
    expect(
      await tool('conductor_spawn_session', {
        task: 'Connect the mail provider.',
        title: 'Mail provider'
      })
    ).toMatch(/^Started #102/)
    await expect.poll(said).toContain('Connect the mail provider.')

    // The person writes to Main; Main's turn is still open when it spawns, as in real use.
    await page
      .getByTestId('sidebar-conductor-row')
      .first()
      .locator('.sidebar-conductor-name')
      .click()
    await expect(page.getByTestId('conductor-main-here')).toBeVisible({ timeout: 10_000 })
    const input = page.locator('textarea.easy-input:visible').first()
    await input.fill('HOLDTURN can u check wd 431 please')
    await input.press('Enter')
    await expect.poll(said).toContain('HOLDTURN can u check wd 431 please')

    // 1. A spawn for it under another title, no key: sent to WD-431's agent, said so.
    const sent = await tool('conductor_spawn_session', {
      task: 'Pung: "can u check wd 431 please". Read the ticket (statusmark) and say where it stands.',
      title: 'Short-link status check'
    })
    expect(sent).toMatch(/^Sent to WD-431 .*instead of starting a new agent: same ticket WD-431/)
    expect(sent).toContain('Tell the person "Sent to WD-431')
    await expect.poll(said).toContain('statusmark')
    expect((await sessions()).length).toBe(2)

    // 2. A finished agent is reopened by it.
    await tool('conductor_close_session', { ticket: 101, how: 'keep' })
    expect((await sessions()).find((s) => s.ticket === 101)?.status).toBe('closed')
    const back = await tool('conductor_spawn_session', {
      task: 'Build the retest (buildmark).',
      title: 'WD-431 Retest build'
    })
    expect(back).toContain('It had finished, so it is reopened')
    await expect
      .poll(async () => (await sessions()).find((s) => s.ticket === 101)?.status)
      .not.toBe('closed')
    await expect.poll(said).toContain('buildmark')
    expect((await sessions()).length).toBe(2)

    // 3. A close title: refused with the candidate; another title for the same message still is;
    //    newTopic says why it is different and starts it.
    const close = await tool('conductor_spawn_session', {
      task: 'Add a fallback mail provider.',
      title: 'Mail provider fallback'
    })
    expect(close).toMatch(/^Not started: this may belong to an agent/)
    expect(close).toContain('#102 "Mail provider"')
    const renamed = await tool('conductor_spawn_session', {
      task: 'Add a fallback mail provider.',
      title: 'Backup sender'
    })
    expect(renamed).toMatch(/^Not started:/)
    expect(renamed).toContain('just turned away for #102')
    const stated = await tool('conductor_spawn_session', {
      task: 'Add a fallback mail provider.',
      title: 'Backup sender',
      newTopic: 'a second provider is new work, not the current provider setup'
    })
    expect(stated).toMatch(/^Started #103/)
    expect((await sessions()).length).toBe(3)
    expect(said()).not.toContain('Add a fallback mail provider.\n---\nAdd a fallback')
  } finally {
    await app.close()
    for (const d of [data, proj, fake, home]) rmSync(d, { recursive: true, force: true })
  }
})
