import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Main may not close a finished agent the person has not seen (2026-12-01: Main closed #228 and seven
 * others right after their finish reports). Drives the real conductor_close_session over HTTP, the way
 * Claude Code calls it, with a stand-in `claude` whose worker always ends with a DONE line:
 *   - right after its report: refused, the agent stays open;
 *   - after the person opened it (the window's read mark `conductor:seen`): closed;
 *   - after it reports again (a follow-up reopened it): refused again, "seen" is per report;
 *   - after the person typed "clean up the finished agents" in Main: closed.
 */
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
    result?: { content: { text?: string }[]; isError?: boolean }
    error?: { message: string }
  }
  if (msg.error) throw new Error(msg.error.message)
  return msg.result!.content.map((c) => c.text ?? '').join('\n')
}

const FAKE = `#!${process.execPath}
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
    out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Done. The header no longer wraps; pushed to main as 1a2b3c4 and checked at three widths.\\n\\nDONE' }] } })
    out({ type: 'result', subtype: 'success', is_error: false, result: 'done' })
  }
})
`

test('conductor: Main cannot close a finished agent the person has not seen', async () => {
  test.setTimeout(150_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-closegate-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-closegate-proj-'))
  const fake = mkdtempSync(join(tmpdir(), 'cove-closegate-cli-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-closegate-home-'))
  writeFileSync(join(proj, 'README.md'), '# e2e\n')
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const urlFile = join(data, 'mcp-url.txt')
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      HOME: home,
      COVE_USER_DATA: data,
      COVE_E2E_PROJECT: proj,
      COVE_E2E_MCP_URL_FILE: urlFile,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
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

    const stateOf = (): Promise<{ state?: string; status: string } | undefined> =>
      page.evaluate(
        async ([ws]) => {
          const st = await window.cove.conductorGet(ws)
          return st?.sessions.find((s) => s.ticket === 101)
        },
        [wsId] as const
      )

    // 1. It reports DONE. Closing it right away is refused and it stays open.
    expect(
      await tool('conductor_spawn_session', {
        task: 'Fix the header so it never wraps.',
        title: 'Fix the header'
      })
    ).toContain('#101')
    await expect.poll(async () => (await stateOf())?.state, { timeout: 30_000 }).toBe('done')
    const refused = await tool('conductor_close_session', { ticket: 101 })
    expect(refused).toMatch(/Not closed: the person hasn't seen #101/)
    expect(refused).toMatch(/closes by itself once they have/)
    expect((await stateOf())?.status).not.toBe('closed')

    // 2. The person opens it (the window's read mark): now it may close.
    const agent = await page.evaluate(
      async ([ws]) => {
        const st = await window.cove.conductorGet(ws)
        return st!.sessions.find((s) => s.ticket === 101)!.chatId
      },
      [wsId] as const
    )
    await page.evaluate((id) => window.cove.conductorSeen?.(id), agent)
    await page.waitForTimeout(500)
    expect(await tool('conductor_close_session', { ticket: 101 })).toMatch(/^Closed/)
    expect((await stateOf())?.status).toBe('closed')

    // 3. A follow-up brings it back and it reports again: the new report is unseen, refused again.
    await tool('conductor_send_to_session', { ticket: 101, text: 'Also check the footer.' })
    await expect.poll(async () => (await stateOf())?.status, { timeout: 30_000 }).not.toBe('closed')
    await expect.poll(async () => (await stateOf())?.state, { timeout: 30_000 }).toBe('done')
    await page.waitForTimeout(1500)
    expect(await tool('conductor_close_session', { ticket: 101 })).toMatch(
      /Not closed: the person hasn't seen/
    )

    // 4. The person says "clean up" in Main: closing is what they asked for.
    const input = page.locator('textarea.easy-input:visible').first()
    await input.fill('clean up the finished agents')
    await input.press('Enter')
    await page.waitForTimeout(1500)
    expect(await tool('conductor_close_session', { ticket: 101 })).toMatch(/^Closed/)
    expect((await stateOf())?.status).toBe('closed')
  } finally {
    await app.close()
  }
})
