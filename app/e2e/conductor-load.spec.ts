import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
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

test('conductor: a spawn on a busy Mac is queued, and starts once the load drops', async () => {
  test.setTimeout(150_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-load-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-load-proj-'))
  const fake = mkdtempSync(join(tmpdir(), 'cove-load-cli-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-load-home-'))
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

    // 1. The person wants this one now: it starts at once, and its agent is told the Mac is busy.
    const now = await tool('conductor_spawn_session', {
      task: 'URGENT-BRIEF: fix the login crash.',
      title: 'Fix login crash',
      now: true
    })
    expect(now).toContain('Started #101')
    await expect.poll(said).toContain('URGENT-BRIEF')
    expect(said()).toContain('[Superagent: the Mac is busy (load 89.0 on 18 cores')
    expect(said()).toContain('targeted tests')

    // 2. Busy Mac: the next spawn is created but held, with a short receipt.
    const held = await tool('conductor_spawn_session', {
      task: 'HELD-BRIEF: redo the pricing page.',
      title: 'Pricing page'
    })
    expect(held).toMatch(/^Queued: Mac busy\. #102/)
    // Main's state block (what its next message carries) names the load and the queued agent.
    const list = await tool('conductor_list_sessions')
    expect(list).toContain('#102')
    const state = await page.evaluate((ws) => window.cove.conductorGet(ws), wsId)
    expect(state!.sessions.find((s) => s.ticket === 102)?.queued).toBe(true)
    expect(state!.load?.line).toBe('Mac busy · 1 queued')

    // The person sees it: the card says queued, not working, and the header line says why.
    await page.getByTestId('sidebar-conductor-row').first().click()
    await expect(page.getByTestId('conductor-main-here')).toBeVisible({ timeout: 10_000 })
    await expect(page.getByTestId('conductor-mac-busy')).toHaveText('Mac busy · 1 queued')
    const card = page.locator('[data-testid="conductor-session"]', { hasText: 'Pricing page' })
    await expect(card.getByTestId('conductor-pill')).toHaveText('Queued: Mac busy')
    await expect(card.getByTestId('conductor-held')).toBeVisible()
    if (process.env.SHOTS) {
      const dir = join(__dirname, '..', '..', '..', '.superagent', 'conductor-load')
      mkdirSync(dir, { recursive: true })
      for (const theme of ['light', 'dark'] as const) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
        await page.waitForTimeout(400)
        await page.screenshot({ path: join(dir, `queued-${theme}.png`) })
      }
    }

    // Its brief has not gone anywhere yet.
    await page.waitForTimeout(3000)
    expect(said()).not.toContain('HELD-BRIEF')

    // 3. The load drops: the held agent starts by itself and gets its brief, without the busy note.
    writeFileSync(loadFile, '4 18')
    await expect.poll(said, { timeout: 30_000 }).toContain('HELD-BRIEF: redo the pricing page.')
    const brief = said()
      .split('---')
      .find((m) => m.includes('HELD-BRIEF'))!
    expect(brief).not.toContain('the Mac is busy')
    await expect
      .poll(async () => (await page.evaluate((ws) => window.cove.conductorGet(ws), wsId))!.load)
      .toBeUndefined()
    await expect(card.getByTestId('conductor-pill')).not.toHaveText('Queued: Mac busy')
    await expect(page.getByTestId('conductor-mac-busy')).toHaveCount(0)
  } finally {
    await app.close()
  }
})
