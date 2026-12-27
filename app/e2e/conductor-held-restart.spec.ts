import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test'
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
 * An order held while the Mac is busy reaches its agent once, however often the app restarts. The window used
 * to keep a copy of the held order and write it back at every start, so main sent it again after each one
 * (2026-12-18 to 25, one agent nine times). Real app, stand-in `claude`. E2E_MAIN runs another build.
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

test('conductor: a held order is sent once, over several restarts', async () => {
  test.setTimeout(170_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-held-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-held-proj-'))
  const fake = mkdtempSync(join(tmpdir(), 'cove-held-cli-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-held-home-'))
  const log = join(fake, 'messages.log')
  const loadFile = join(fake, 'load')
  const urlFile = join(data, 'mcp-url.txt')
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  writeFileSync(join(proj, 'README.md'), '# e2e\n')
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const times = (): number =>
    existsSync(log) ? readFileSync(log, 'utf8').split('HELD-BRIEF').length - 1 : 0
  let app: ElectronApplication | undefined
  const start = async (load: string): Promise<import('@playwright/test').Page> => {
    writeFileSync(loadFile, load)
    rmSync(urlFile, { force: true })
    app = await electron.launch({
      args: [
        process.env.E2E_MAIN ?? join(__dirname, '..', 'out', 'main', 'index.js'),
        '--use-mock-keychain',
        '--password-store=basic'
      ],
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
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 20_000 })
    await expect.poll(() => existsSync(urlFile)).toBe(true)
    mcpUrl = readFileSync(urlFile, 'utf8')
    return page
  }
  try {
    const page = await start('89 18')
    const made = await page.evaluate(async () => {
      const tree = await window.cove.storeTree()
      const ws = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!
      return { wsId: ws.id, state: await window.cove.conductorEnable(ws.id, []) }
    })
    wsId = made.wsId
    mainId = made.state!.chatId
    expect(
      await tool('conductor_spawn_session', {
        task: 'HELD-BRIEF: redo the pricing page.',
        title: 'Pricing page'
      })
    ).toMatch(/^Queued: Mac busy/)
    await app!.close()

    // Still busy after a restart: still held, not lost. Then there is room, and it goes.
    await start('89 18')
    expect(times()).toBe(0)
    writeFileSync(loadFile, '4 18')
    await expect.poll(times, { timeout: 30_000 }).toBe(1)
    await app!.close()

    for (let i = 0; i < 2; i++) {
      const p = await start('4 18')
      await p.waitForTimeout(8_000)
      await app!.close()
    }
    expect(times()).toBe(1)
  } finally {
    await app?.close().catch(() => undefined)
    for (const d of [data, proj, fake, home]) rmSync(d, { recursive: true, force: true })
  }
})
