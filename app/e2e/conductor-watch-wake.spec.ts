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
 * The Conductor is woken when what it waits for comes true, without the person asking "status?".
 * A watch on "load < 30" with a fake load source (COVE_E2E_LOAD, conductor-load's test-only stand-in) is kept
 * in Main's state block (never shown in the agents list), and when the load drops Main gets ONE
 * "[Superagent] Watch … fired" message, drawn as a quiet notice row.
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

const SHOTS = join(__dirname, '..', '..', '..', '.superagent', 'keep', 'conductor-watch')

test('conductor: a watch on the load wakes Main once when it drops', async () => {
  test.setTimeout(150_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-watch-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-watch-proj-'))
  const fake = mkdtempSync(join(tmpdir(), 'cove-watch-cli-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-watch-home-'))
  const log = join(fake, 'messages.log')
  const loadFile = join(fake, 'load.txt')
  writeFileSync(loadFile, '45 18')
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  writeFileSync(join(proj, 'README.md'), '# e2e\n')
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  mkdirSync(SHOTS, { recursive: true })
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
      COVE_E2E_WATCH_MS: '700',
      FAKE_LOG: log,
      HOME: home,
      NODE_ENV: 'production'
    }
  })
  try {
    const page: Page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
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

    // A worker that will be waiting, so the view has a real agent in it.
    await tool('conductor_spawn_session', {
      task: 'Run the e2e suite once the load is low.',
      title: 'Estimated progress per agent'
    })

    const said = await tool('conductor_watch', {
      when: 'load_below',
      value: 30,
      then: 'tell #101 to run its e2e suite'
    })
    expect(said).toContain('Watching: load < 30')
    // Bad input is refused with what is missing.
    await expect(tool('conductor_watch', { when: 'idle', then: 'x' })).resolves.toContain(
      'needs agent'
    )

    await page.getByTestId('sidebar-conductor-row').first().locator('.sidebar-conductor-name').click()
    await expect(page.getByTestId('conductor-main-here')).toBeVisible({ timeout: 10_000 })
    // Watches are the Conductor's own bookkeeping (in Main's state block): never a row in the
    // agents header (removed 2026-11-30, "this status here is useless").
    await expect(page.getByTestId('conductor-watches')).toHaveCount(0)

    const theme = (dark: boolean): Promise<void> =>
      page.evaluate(
        (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
        dark
      )
    if (process.env.WATCH_SHOTS) {
      await theme(false)
      await page.screenshot({ path: join(SHOTS, 'watch-line-light.png') })
      await theme(true)
      await page.screenshot({ path: join(SHOTS, 'watch-line-dark.png') })
      await theme(false)
    }

    // Several ticks at a high load: nothing.
    await page.waitForTimeout(2500)
    const fired = (): number =>
      (existsSync(log) ? readFileSync(log, 'utf8') : '').split(
        '[Superagent] Watch "load < 30" fired'
      ).length - 1
    expect(fired()).toBe(0)

    // The load drops: Main is woken once, naming the watch and what it said it would do.
    writeFileSync(loadFile, '13 18')
    await expect.poll(fired, { timeout: 20_000 }).toBe(1)
    expect(readFileSync(log, 'utf8')).toContain(
      'the load is 13.0. You said you would: tell #101 to run its e2e suite'
    )
    // More ticks: still once.
    await page.waitForTimeout(3000)
    expect(fired()).toBe(1)

    // The wake-up is a quiet notice, not the person's bubble.
    const note = page.locator('[data-testid="system-notice"][data-kind="watch"]')
    await expect(note).toHaveCount(1, { timeout: 15_000 })
    await expect(note).toContainText('load < 30')
    await expect(page.locator('.easy-user', { hasText: '[Superagent] Watch' })).toHaveCount(0)
    if (process.env.WATCH_SHOTS) {
      await theme(false)
      await page.screenshot({ path: join(SHOTS, 'watch-fired-light.png') })
      await theme(true)
      await page.screenshot({ path: join(SHOTS, 'watch-fired-dark.png') })
    }
  } finally {
    await app.close()
    for (const d of [data, proj, fake, home]) rmSync(d, { recursive: true, force: true })
  }
})
