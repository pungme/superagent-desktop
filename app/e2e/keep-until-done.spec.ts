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
/**
 * "Keep going until done" in the real app with a stand-in `claude` that stops after every step
 * (shared/keep-until-done.ts, main/keep-until-done.ts).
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
    // A long job that stops after every step: six stops in a row (the old keeper stops at six, the
    // stall watcher at three), then it is honestly done.
    if (text.includes('QUIETJOB')) say('I looked at the header file.')
    else if (text.includes('ASKME')) say('Two ways to go.\\n\\n\`\`\`ask\\n{"question":"Which way?","options":[{"label":"A"},{"label":"B"}]}\\n\`\`\`')
    else if (n < 8) say('Step ' + n + ' is in. Next I will do step ' + (n + 1) + '.')
    else say('Every step is in and checked.\\n\\nDONE')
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


test('keep going until done: an agent that stops seven times is sent on until DONE; asks stop it; the switch is on the card', async () => {
  test.setTimeout(150_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-kud-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-kud-proj-'))
  const fake = mkdtempSync(join(tmpdir(), 'cove-kud-cli-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-kud-home-'))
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
      // The pauses (3 s, 3 s, 15 s, 30 s …) shrink to a few hundred milliseconds.
      COVE_E2E_KEEP_SCALE: '0.02',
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
    type S = { ticket: number | null; chatId: string; keepUntilDone?: boolean; keepRunCount?: number; keepRunNote?: string; summary: string }
    const sessions = (): Promise<S[]> =>
      page.evaluate(async (id) => (await window.cove.conductorGet(id))!.sessions as never, wsId)
    const sends = (): number => (readFileSync(log, 'utf8').match(/\[Conductor\] Keep going until the task is done/g) ?? []).length

    // 101: switched on by the Conductor's spawn option. Seven stops, six continues past the old caps.
    await tool('conductor_spawn_session', {
      task: 'Do the long migration, step by step.',
      title: 'Long migration',
      keep_going_until_done: true
    })
    await expect
      .poll(async () => (await sessions())[0]?.keepRunCount, { timeout: 60_000 })
      .toBe(7)
    expect(sends()).toBe(7)
    expect((await sessions())[0].keepUntilDone).toBe(true)
    // It said DONE: nothing more is sent.
    await page.waitForTimeout(2500)
    expect(sends()).toBe(7)

    // The card shows the chip, and its menu holds the switch.
    await page.getByTestId('sidebar-conductor-row').first().locator('.sidebar-conductor-name').click()
    await expect(page.getByTestId('conductor-main-here')).toBeVisible({ timeout: 10_000 })
    const card = page.locator('[data-testid="conductor-session"]', { hasText: 'Long migration' })
    await card.hover()
    await expect(card.getByTestId('conductor-keeps-going')).toContainText('until done · 7')
    // Its ⋯ menu holds the switch (the hover toolbar's state button).
    await card.hover()
    await card.locator('.cr-actions').waitFor({ state: 'visible' })
    await card.getByTestId('agent-state-menu').click()
    const item = page.getByTestId('agent-keep-until-done')
    await expect(item).toHaveAttribute('aria-checked', 'true')
    await item.click()
    await expect.poll(async () => (await sessions())[0]?.keepUntilDone ?? false).toBe(false)
    await expect(card.getByTestId('conductor-keeps-going')).toHaveCount(0)
    // …and the opened agent's header holds it too.
    await card.click({ position: { x: 60, y: 14 } })
    const head = page.getByTestId('conductor-inspector-keep')
    await expect(head).toHaveAttribute('aria-pressed', 'false')
    await head.click()
    await expect(head).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(async () => (await sessions())[0]?.keepUntilDone ?? false).toBe(true)
    await head.click()
    await expect.poll(async () => (await sessions())[0]?.keepUntilDone ?? false).toBe(false)
    await page.getByTestId('conductor-inspector-back').click()

    // 102: an ask is the person's: the switch is on, nothing is sent on top of it.
    await tool('conductor_spawn_session', {
      task: 'ASKME choose a way.',
      title: 'Choose a way',
      keep_going_until_done: true
    })
    await page.waitForTimeout(4000)
    const ask = (await sessions()).find((s) => s.ticket === 102)!
    expect(ask.keepRunCount ?? 0).toBe(0)
    expect(sends()).toBe(7)

    // The person's words: "keep it going" on 102 through the tool, and the switch off again.
    expect(await tool('conductor_keep_going_until_done', { ticket: 102, on: false })).toContain('no longer')
    await expect.poll(async () => (await sessions()).find((s) => s.ticket === 102)?.keepUntilDone ?? false).toBe(false)

    // Main itself (Settings under its box). Nothing its agents left open: it is not pushed.
    const mainSends = (): string[] =>
      readFileSync(log, 'utf8').split('\n---\n').filter((m) => m.includes('Until done is on in this chat'))
    const untilDone = (): Promise<{ on: boolean; note: string }> =>
      page.evaluate((id) => window.cove.untilDoneGet(id), mainId)
    expect(await untilDone()).toMatchObject({ on: false })
    await page.evaluate((id) => window.cove.untilDoneSet(id, true), mainId)
    await expect.poll(async () => (await untilDone()).note, { timeout: 20_000 }).toMatch(/^Nothing is left/)
    expect(mainSends()).toHaveLength(0)
    // An agent that stopped without finishing: Main is sent on, told it holds no new go.
    await tool('conductor_spawn_session', { task: 'QUIETJOB look at the header.', title: 'Look at the header' })
    await expect.poll(() => mainSends().length, { timeout: 40_000 }).toBeGreaterThan(0)
    expect(mainSends()[0]).toContain('1 agent has stopped with work left')
    expect(mainSends()[0]).toContain('This message is not a go')
  } finally {
    await app.close()
    for (const d of [data, proj, fake, home]) rmSync(d, { recursive: true, force: true })
  }
})
