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
 * Conductor keeps worker sessions going, in the real app with a stand-in `claude`: a session that
 * stops on "want me to continue?" is sent "continue" by itself and finishes; one that needs an API
 * key is left alone and Main is told; the card shows a "nudged 1×" chip; the per-session
 * switch turns it off.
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
out({ type: 'system', subtype: 'init', session_id: 's-w', model: 'claude-opus-5-5', tools: [] })
let buf = ''
let n = 0
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
    let msg; try { msg = JSON.parse(line) } catch { continue }
    if (msg.type !== 'user') continue
    const text = typeof msg.message.content === 'string' ? msg.message.content : msg.message.content.map((p) => p.text || '').join('')
    fs.appendFileSync(process.env.FAKE_LOG, text + '\\n---\\n')
    n++
    const say = (t) => out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: t }] } })
    out({ type: 'assistant', message: { id: 'u' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: 'tu' + n + Math.random(), name: 'Read', input: { file_path: '/tmp/x' + n } }] } })
    if (text.includes('NEEDKEY')) say('I need your API key for the mail provider before I can go on.')
    else if (text.startsWith('[Conductor]')) say('All pages are fixed now. Done, and the tests pass.')
    else say('Fixed the home page ' + n + '. Want me to continue with the other pages?')
    out({ type: 'result', subtype: 'success', is_error: false, result: 'done' })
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

test('conductor: an idle session that stopped early is sent on; one that needs the person is not', async () => {
  test.setTimeout(120_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-keep-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-keep-proj-'))
  const fake = mkdtempSync(join(tmpdir(), 'cove-keep-cli-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-keep-home-'))
  const log = join(fake, 'messages.log')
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
      FAKE_LOG: log,
      HOME: home,
      NODE_ENV: 'production'
    }
  })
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
    const sessions = (): Promise<
      { ticket: number | null; keptGoing?: number; keepNote?: string; summary: string }[]
    > => page.evaluate(async (id) => (await window.cove.conductorGet(id))!.sessions, wsId)

    // 101 stops on "want me to continue?": Conductor sends "continue" and it finishes.
    await tool('conductor_spawn_session', {
      task: 'Fix the header on every page.',
      title: 'Fix header'
    })
    await expect.poll(async () => (await sessions())[0]?.keptGoing, { timeout: 30_000 }).toBe(1)
    await expect
      .poll(async () => (await sessions())[0]?.summary, { timeout: 30_000 })
      .toContain('All pages are fixed now.')
    const said = readFileSync(log, 'utf8')
    expect(said).toContain('[Conductor] Yes, continue.')
    expect(said.match(/\[Conductor\] Yes, continue\./g)).toHaveLength(1)

    // 102 needs an API key: not pushed, Main is told, the card says so.
    await tool('conductor_spawn_session', {
      task: 'NEEDKEY connect the mail provider.',
      title: 'Mail provider'
    })
    await expect
      .poll(async () => (await sessions()).find((s) => s.ticket === 102)?.keepNote, {
        timeout: 30_000
      })
      .toContain('Needs you')
    await expect
      .poll(() => readFileSync(log, 'utf8'), { timeout: 30_000 })
      .toContain('[Superagent] The session "Mail provider"')
    expect(readFileSync(log, 'utf8').match(/\[Conductor\] Yes, continue\./g)).toHaveLength(1)
    expect((await sessions()).find((s) => s.ticket === 102)?.keptGoing ?? 0).toBe(0)

    // The card shows it; the switch turns it off for one session.
    await page.getByTestId('sidebar-conductor-row').first().locator('.sidebar-conductor-name').click()
    await expect(page.getByTestId('conductor-main-here')).toBeVisible({ timeout: 10_000 })
    const header = page.locator('[data-testid="conductor-session"]', { hasText: 'Fix header' })
    // A waiting agent is a slim row: its chips show once the pointer rests on it.
    await header.hover()
    await expect(header.getByTestId('conductor-nudged')).toHaveText('nudged 1×')
    await expect(header.getByTestId('conductor-nudged')).toHaveAttribute(
      'title',
      /^Stopped early, so the Conductor told it to continue \(1×\)\. Last: /
    )
    await expect(
      page
        .locator('[data-testid="conductor-session"]', { hasText: 'Mail provider' })
        .getByTestId('conductor-kept')
    ).toContainText('Needs you')
    await tool('conductor_spawn_session', {
      task: 'Fix the footer on every page.',
      title: 'Fix footer'
    })
    const footer = page.locator('[data-testid="conductor-session"]', { hasText: 'Fix footer' })
    await footer.getByTestId('conductor-keepgoing-toggle').click({ force: true })
    // The chips (here "nudges off") are on the opened card: hover opens it.
    await footer.hover()
    await expect(footer.getByTestId('conductor-nudge-off')).toHaveText('nudges off')
    await page.waitForTimeout(6000)
    expect((await sessions()).find((s) => s.ticket === 103)?.keptGoing ?? 0).toBe(0)
    expect(readFileSync(log, 'utf8').match(/\[Conductor\] Yes, continue\./g)).toHaveLength(1)

    // Titles name the work only, and work for a ticket that has an agent goes to that agent
    // (shared/route-match.ts): the spawn becomes a send, said in its result.
    await tool('conductor_spawn_session', {
      task: 'Plan it.',
      title: 'Conductor: WD-231 Check ticket'
    })
    const t231 = (await sessions()).find((x) => x.ticket === 104) as { title?: string } | undefined
    expect(t231?.title).toBe('WD-231 Check ticket')
    const again = await tool('conductor_spawn_session', {
      task: 'Plan WD-231 in detail.',
      title: 'WD-231 Plan it'
    })
    expect(again).toMatch(/^Sent to WD-231 .*instead of starting a new agent: same ticket WD-231/)
    expect((await sessions()).filter((x) => x.ticket != null)).toHaveLength(4)
    // A close title is a possible follow-up: refused with the candidate; newTopic says why it is new.
    const close = await tool('conductor_spawn_session', { task: 'Add a fallback mail provider.', title: 'Mail provider fallback' })
    expect(close).toMatch(/^Not started: this may belong to an agent/)
    expect(close).toContain('"Mail provider"')
    const stated = await tool('conductor_spawn_session', {
      task: 'Add a fallback mail provider.',
      title: 'Mail provider fallback',
      newTopic: 'a second provider is new work, not the current provider fix'
    })
    expect(stated).toMatch(/^Started /)
    expect((await sessions()).filter((x) => x.ticket != null)).toHaveLength(5)
    const renamed = await tool('conductor_rename_session', {
      ticket: 101,
      title: 'Conductor: Header on every page'
    })
    expect(renamed).toContain('"Header on every page"')

    // Closed Done session, new work for its ticket: sent to it, which brings it back.
    await tool('conductor_close_session', { ticket: 104, how: 'keep' })
    const closed = await page.evaluate(
      async (id) =>
        (await window.cove.conductorGet(id))!.sessions.find((x) => x.ticket === 104)?.status,
      wsId
    )
    expect(closed).toBe('closed')
    expect(
      await tool('conductor_spawn_session', { task: 'Build it.', title: 'WD-231 Build it' })
    ).toContain('It had finished, so it is reopened')
    await tool('conductor_send_to_session', { ticket: 104, text: 'Now plan and build it.' })
    await expect
      .poll(
        async () =>
          page.evaluate(
            async (id) =>
              (await window.cove.conductorGet(id))!.sessions.find((x) => x.ticket === 104)?.status,
            wsId
          ),
        { timeout: 20_000 }
      )
      .not.toBe('closed')
  } finally {
    await app.close()
    for (const d of [data, proj, fake, home]) rmSync(d, { recursive: true, force: true })
  }
})
