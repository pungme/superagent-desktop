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

const SHOTS = join(__dirname, '..', '..', '..', '.superagent', 'keep')

/**
 * Superagent's own messages to an agent are notices, not the person's bubble. Real path: a session
 * that needs the person makes Superagent tell Main; the saved transcript carries the mark; and a
 * seeded transcript of real shape (several kinds of notice among real messages, old unmarked ones
 * included) shows quiet rows with the agent as a chip that opens that agent.
 */
test('conductor: Superagent notices are quiet rows, not user bubbles', async () => {
  test.setTimeout(150_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-notice-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-notice-proj-'))
  const fake = mkdtempSync(join(tmpdir(), 'cove-notice-cli-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-notice-home-'))
  const log = join(fake, 'messages.log')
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
      FAKE_LOG: log,
      HOME: home,
      NODE_ENV: 'production'
    }
  })
  try {
    const page: Page = await app.firstWindow()
    await page.setViewportSize({ width: 1500, height: 900 })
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

    // Real-shaped history: the person, Main's replies, and every kind of notice (some saved before
    // the mark existed, so only their prefix says what they are).
    const T = Date.now() - 3 * 3600_000
    const m = (
      i: number,
      role: 'user' | 'assistant',
      text: string,
      extra: Record<string, unknown> = {}
    ): string =>
      JSON.stringify({
        kind: 'msg',
        msg: { id: `seed-${i}`, role, text, at: T + i * 240_000, ...extra }
      })
    const note = (i: number, text: string, marked = true): string =>
      m(i, 'user', text, marked ? { source: 'superagent', system: true } : {})
    const seeded = [
      m(0, 'user', 'Fix the header on every page, and connect the mail provider.'),
      m(
        1,
        'assistant',
        'On it. I started two agents: **Fix header** (#101) and **Mail provider** (#102).'
      ),
      note(
        2,
        '[Superagent] The session "Mail provider" went idle and Conductor did not send it on. Needs you: it needs your API key for the mail provider. Tell the person in a sentence or two what it is waiting for. Do not start or message anything for it.'
      ),
      m(3, 'assistant', 'Mail provider is waiting for your API key before it can go on.'),
      m(4, 'user', 'I will paste it in a minute. How is the header going?'),
      note(
        5,
        '[Superagent] "Fix header" (#101) finished and is ready to land: 3 commits on fix-header not on main, touching Header.tsx, header.css. No other agent touches the same files. Check the project\'s CLAUDE.md for its own rules first.',
        false
      ),
      m(6, 'assistant', 'The header is done: three commits, ready to land. Want me to merge it?'),
      note(
        7,
        '[Superagent] The reviewer\'s verdict on "Fix header" (#101): PASS WITH NOTES.\nOne spacing nit in dark mode.\n\nPassed with notes: mention the notes to the person.'
      ),
      note(
        8,
        '[Superagent] "Mail provider" (#102) just finished a turn. You promised: "tell the person when the key works" (done when: the test mail goes out). Check whether that is now true.'
      ),
      note(
        9,
        '[Superagent] "Fix header" and "Mail provider" all changed Header.tsx, a place where agents overwrite each other. Nobody has looked at the combined result.',
        false
      ),
      m(10, 'user', 'yes, merge it')
    ]
    const seed = await page.evaluate(
      async ({ id, items }) => {
        const snap = await window.cove.chatLoadSnapshot(id)
        return window.cove.chatSavePatch(id, {
          revision: snap.revision,
          operation: 'seed',
          length: items.length,
          changes: items.map((j, i) => [i, j] as [number, string])
        })
      },
      { id: mainId, items: seeded }
    )
    expect(seed.revision).toBeGreaterThan(0)

    // Real path: this session needs the person, so Superagent tells Main.
    await tool('conductor_spawn_session', {
      task: 'Fix the header on every page.',
      title: 'Fix header'
    })
    await tool('conductor_spawn_session', {
      task: 'NEEDKEY connect the mail provider.',
      title: 'Mail provider'
    })
    await expect
      .poll(() => (existsSync(log) ? readFileSync(log, 'utf8') : ''), { timeout: 30_000 })
      .toContain('[Superagent] The session "Mail provider"')
    // The saved transcript carries the mark.
    await expect
      .poll(
        async () =>
          page.evaluate(async (id) => {
            const snap = await window.cove.chatLoadSnapshot(id)
            const items = JSON.parse(snap.json ?? '[]') as {
              msg?: { text: string; source?: string; system?: boolean }
            }[]
            return items.filter(
              (i) =>
                i.msg?.text.startsWith('[Superagent] The session "Mail provider"') &&
                i.msg.source === 'superagent' &&
                i.msg.system
            ).length
          }, mainId),
        { timeout: 30_000 }
      )
      .toBeGreaterThan(0)

    await page
      .getByTestId('sidebar-conductor-row')
      .first()
      .locator('.sidebar-conductor-name')
      .click()
    await expect(page.getByTestId('conductor-main-here')).toBeVisible({ timeout: 10_000 })
    const rows = page.getByTestId('system-notice')
    await expect(rows.first()).toBeVisible({ timeout: 15_000 })
    // Seeded: 5 notices (2 old, unmarked) + the real one.
    expect(await rows.count()).toBeGreaterThanOrEqual(6)
    const kinds = await rows.evaluateAll((els) => els.map((e) => e.getAttribute('data-kind')))
    expect(kinds).toEqual(
      expect.arrayContaining(['needs-you', 'ready', 'verdict', 'promise', 'overlap'])
    )
    // None of them is a bubble, and the person's own words still are.
    await expect(page.locator('.easy-user', { hasText: '[Superagent]' })).toHaveCount(0)
    await expect(page.locator('.easy-user', { hasText: 'yes, merge it' })).toHaveCount(1)
    await expect(
      page.locator('.easy-user', { hasText: 'Fix the header on every page' })
    ).toHaveCount(1)
    // Only the person's last message offers Edit.
    await expect(page.locator('.easy-msg-edit')).toHaveCount(1)
    // One quiet line in the Conductor's voice, never the instruction behind it.
    const texts = await rows.evaluateAll((els) => els.map((e) => e.textContent ?? ''))
    for (const t of texts) expect(t).not.toMatch(/Tell the person|\[Superagent\]|Say nothing/)
    await expect(page.locator('.sn-raw')).toHaveCount(0)
    // The line about an agent opens it.
    const chip = rows
      .filter({ hasText: 'needs you, let me look' })
      .first()
      .getByTestId('system-notice-label')
    await expect(chip).toContainText('Mail provider')
    await chip.click()
    await expect(page.getByTestId('conductor-inspector')).toBeVisible({ timeout: 10_000 })

    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
      await page.waitForTimeout(400)
      await rows.first().scrollIntoViewIfNeeded()
      await page.screenshot({ path: join(SHOTS, `notices-${theme}.png`) })
    }
  } finally {
    await app.close()
    for (const d of [data, proj, fake, home]) rmSync(d, { recursive: true, force: true })
  }
})
