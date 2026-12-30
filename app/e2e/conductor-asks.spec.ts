import { test, expect, _electron as electron } from '@playwright/test'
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
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

/**
 * An agent that ends its message with an ```ask block: the options are buttons on the agent's card
 * and in the open agent (not raw JSON in a code block), a click reaches the agent, and the
 * Conductor reads the question and options structured (never cut off with the tail of the message).
 * SHOT=<folder> saves light and dark pictures.
 */
const q = (s: string): string => `'${s.replace(/'/g, "''")}'`
const ev = (chat: string, seq: number, kind: string, d: object): string =>
  `INSERT INTO chat_events(chatId,seq,ts,kind,data) VALUES(${q(chat)},${seq},${Date.now() + seq},${q(kind)},${q(JSON.stringify({ kind, ...d }))});`
const sql = (db: string, text: string): void => {
  execFileSync('/usr/bin/sqlite3', [db], { input: text })
}

const ASK =
  '```ask\n{"question": "Go ahead with the fix?", "multiple": false, "options": [{"label": "Fix on dev, then Ingenia test", "hint": "Patch the 7 places, prove on Hetzner dev, then tag for Ingenia test; prod waits for your go"}, {"label": "Only Hetzner dev for now"}, {"label": "Ask Zoltan for a nightly restart meanwhile", "hint": "I\'d write the short message"}]}\n```'
const PROSE = Array.from(
  { length: 30 },
  (_, i) => `- Finding ${i}: the debug FIFO manager re-checks every entry each second.`
).join('\n')
const REPLY = `Cause found.\n\n${PROSE}\n\nNext step I'd suggest: put the fix on Hetzner dev, check that the thread stays idle.\n\n${ASK}`

const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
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
    const reply = text.includes('SECOND ROUND') ? 'Second round.\\n\\n' + ${JSON.stringify(ASK)} : 'Noted, going ahead.'
    out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: reply }] } })
    out({ type: 'result', subtype: 'success', is_error: false, result: 'done' })
  }
})
`

test('an agent waiting on a question: options on its card and in the agent, answers reach it', async () => {
  test.setTimeout(180_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-asks-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-asks-proj-'))
  const fake = mkdtempSync(join(tmpdir(), 'cove-asks-cli-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-asks-home-'))
  const log = join(fake, 'messages.log')
  const urlFile = join(data, 'mcp-url.txt')
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  writeFileSync(join(proj, 'README.md'), '# demo\n')
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const launch = (withFake: boolean): ReturnType<typeof electron.launch> =>
    electron.launch({
      args: [join(__dirname, '..', 'out', 'main', 'index.js')],
      env: {
        ...process.env,
        COVE_USER_DATA: data,
        COVE_E2E_PROJECT: proj,
        COVE_E2E_MCP_URL_FILE: urlFile,
        ...(withFake
          ? { COVE_E2E_CLAUDE_BIN: join(fake, 'claude'), FAKE_LOG: log, HOME: home }
          : {}),
        NODE_ENV: 'production'
      }
    })
  let app = await launch(false)
  try {
    let page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => localStorage.setItem('cove.onboarded', '1'))
    const made = await page.evaluate(async () => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === 'e2e-project')!
      const id = await window.cove.chatCreate(w.id)
      await window.cove.chatUpdate(id, { title: 'monitoring' })
      const st = await window.cove.conductorEnable(w.id, [id])
      return { id, ws: w.id, main: st!.chatId }
    })
    await page.waitForTimeout(500)
    await app.close()
    sql(
      join(data, 'cove.db'),
      [
        'BEGIN;',
        ev(made.id, 1, 'user', { text: 'Why is the API slow on idle dev?' }),
        ev(made.id, 2, 'assistant', { text: REPLY }),
        'COMMIT;'
      ].join('\n')
    )

    app = await launch(true)
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 20_000 })
    await expect.poll(() => existsSync(urlFile)).toBe(true)
    const mcpUrl = readFileSync(urlFile, 'utf8')
    const shot = async (name: string): Promise<void> => {
      if (!process.env.SHOT) return
      mkdirSync(process.env.SHOT, { recursive: true })
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
        await page.waitForTimeout(300)
        await page.screenshot({ path: join(process.env.SHOT, `asks-${name}-${theme}.png`) })
      }
    }
    if (process.env.SHOT)
      await page.addStyleTag({
        content:
          'html[data-theme="dark"] .sidebar{background:#26272e!important}html:not([data-theme="dark"]) .sidebar{background:#f1f1f4!important}'
      })

    // What the Conductor reads: the whole question, structured, not the first 900 characters.
    const res = await fetch(
      `${mcpUrl}?ws=${encodeURIComponent(made.ws)}&chat=${encodeURIComponent(made.main)}`,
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
          params: { name: 'conductor_inspect_session', arguments: { ticket: 101 } }
        })
      }
    )
    const body = await res.text()
    expect(body).toContain('ASK BLOCK')
    expect(body).toContain('Go ahead with the fix?')
    expect(body).toContain('Ask Zoltan for a nightly restart meanwhile')

    // The card: the question and its options as buttons, no raw JSON.
    await page.getByTestId('sidebar-conductor-row').first().locator('.sidebar-conductor-name').click()
    const card = page.getByTestId('conductor-card-ask')
    await expect(card).toBeVisible({ timeout: 15_000 })
    await expect(card).toContainText('Go ahead with the fix?')
    // Three options and "Other…" for an answer of your own.
    await expect(card.locator('.easy-choices').getByRole('button')).toHaveCount(4)
    await shot('card')
    await page.waitForTimeout(800) // a card that just came takes no answer
    await card.getByRole('button', { name: /Only Hetzner dev for now/ }).click()
    await expect
      .poll(() => (existsSync(log) ? readFileSync(log, 'utf8') : ''))
      .toContain('Only Hetzner dev for now')
    await expect(page.getByTestId('conductor-card-ask')).toHaveCount(0, { timeout: 15_000 })

    // The opened agent is its real chat (docked, outside the inspector). It does not read the
    // events table, so a second question comes the way it really does: the agent asks again.
    await page.getByTestId('conductor-session').first().locator('.cr-open').click()
    const chat = page.getByTestId('agent-docked-chat')
    await expect(chat).toBeVisible({ timeout: 15_000 })
    await expect(chat.locator('pre')).toHaveCount(0) // no raw JSON code block
    // The first answer, given on the card, is in the conversation as what was sent.
    await expect(chat).toContainText('Only Hetzner dev for now')
    // The very same question within two seconds of its answer is that question still (`answeredRecord`).
    await page.waitForTimeout(2500)
    await chat.locator('textarea.easy-input').fill('SECOND ROUND please')
    await chat.locator('textarea.easy-input').press('Enter')
    // Asked in the card above the Conductor's message box; this chat only says that it waits.
    const live = page.getByTestId('conductor-card-ask')
    await expect(chat.getByTestId('decision-pointer')).toBeVisible({ timeout: 15_000 })
    await expect(chat.locator('.easy-choices:not(.answered):not(.stale)')).toHaveCount(0)
    await expect(live.getByRole('button', { name: /Ask Zoltan/ })).toBeVisible({ timeout: 15_000 })
    await shot('inspector')
    await page.waitForTimeout(800)
    await live.getByRole('button', { name: /Ask Zoltan/ }).click()
    await expect.poll(() => readFileSync(log, 'utf8')).toContain('Ask Zoltan for a nightly restart')
    // An answered ask shows what was chosen, not the options again.
    await expect(chat.getByTestId('choices-answered').last()).toContainText('Ask Zoltan')
  } finally {
    await app.close().catch(() => undefined)
    for (const d of [data, proj, fake, home]) rmSync(d, { recursive: true, force: true })
  }
})
