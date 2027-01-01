import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OWN_HOOK_JS } from '../src/test/own-app'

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
    expect(held).toMatch(/^Queued: Mac busy: load [\d.]+ on \d+ cores(, \d+ ahead of it)?\. #102/)
    // Main's state block (what its next message carries) names the load and the queued agent.
    const list = await tool('conductor_list_sessions')
    expect(list).toContain('#102')
    const state = await page.evaluate((ws) => window.cove.conductorGet(ws), wsId)
    expect(state!.sessions.find((s) => s.ticket === 102)?.queued).toBe(true)
    expect(state!.load?.line).toBe('Mac busy · 1 queued')

    // The person sees it: the card says queued, not working, and the header line says why.
    await page.getByTestId('sidebar-conductor-row').first().locator('.sidebar-conductor-name').click()
    await expect(page.getByTestId('conductor-main-here')).toBeVisible({ timeout: 10_000 })
    // One status in the agents header; the numbers and the waiting agent are in its popover.
    const status = page.getByTestId('conductor-mac-busy')
    // The whole line is its label; on a narrow header it shows a shorter form ("Busy · 1 queued").
    await expect(status).toHaveAttribute('aria-label', 'Mac busy · 1 queued')
    await expect(status).toHaveText(/^(Mac busy · 1 queued|Busy · 1 queued|Busy)$/, {
      useInnerText: true
    })
    await status.click()
    const pop = page.getByTestId('mac-status-pop')
    await expect(pop).toContainText('Load89 on 18 cores')
    await expect(pop).toContainText('Waiting to start 1')
    await expect(pop).toContainText('#102 Pricing page')
    await expect(pop.getByTestId('mac-status-holdback')).toBeChecked()
    await status.click()
    await expect(pop).toHaveCount(0)
    const card = page.locator('[data-testid="conductor-session"]', { hasText: 'Pricing page' })
    await expect(card.getByTestId('conductor-pill')).toHaveAttribute('title', /Queued: Mac busy/)
    // A queued agent is a slim row; its "Start now" shows once the pointer rests on it.
    await card.hover()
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
    await expect(
      card.locator('[data-testid=conductor-pill][title^="Queued: Mac busy"]')
    ).toHaveCount(0)
    // Calm again: only the small dot stays, with no words.
    await expect(page.getByTestId('conductor-mac-busy')).toHaveText('', { useInnerText: true })
  } finally {
    await app.close()
  }
})

/**
 * A stand-in `claude` that runs a "heavy" command: on a message with HEAVY-<tag> it asks the app's
 * PreToolUse hook (the real gate) for a build slot, writes GRANTED-<tag> when it may run, and holds
 * the slot until the test writes release-<tag>, then ends its turn (which gives the slot back).
 */
const HEAVY_FAKE = `#!${process.execPath}
${OWN_HOOK_JS}const fs = require('fs')
const path = require('path')
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) { console.log('Header'); process.exit(0) }
const sid = 's-' + process.pid + '-' + Math.random().toString(36).slice(2)
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5-5', tools: [] })
const dir = path.dirname(process.env.FAKE_LOG)
const done = () => out({ type: 'result', subtype: 'success', is_error: false, result: 'done', session_id: sid })
async function heavy(tag) {
  const id = 'tu-' + tag
  out({ type: 'assistant', message: { id: 'h' + tag, role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'npx vitest run' } }] } })
  await fetch(ownHook() + '/PreToolUse', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-cove-workspace': process.env.COVE_WORKSPACE_ID || '' },
    body: JSON.stringify({ session_id: sid, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'npx vitest run' }, tool_use_id: id })
  })
  fs.appendFileSync(process.env.FAKE_LOG, 'GRANTED-' + tag + '\\n---\\n')
  while (!fs.existsSync(path.join(dir, 'release-' + tag))) await new Promise((r) => setTimeout(r, 200))
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } })
  out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Tests ran.' }] } })
  done()
}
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
    const m = text.match(/HEAVY-(\\w+)/)
    if (m) { heavy(m[1]); continue }
    out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Noted.' }] } })
    done()
  }
})
`

test('conductor: on a busy Mac a second heavy job waits for the build slot, and the person and Main see it', async () => {
  test.setTimeout(150_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-slot-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-slot-proj-'))
  const fake = mkdtempSync(join(tmpdir(), 'cove-slot-cli-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-slot-home-'))
  const log = join(fake, 'messages.log')
  const loadFile = join(fake, 'load')
  // Busy: the gate gives one slot at a time.
  writeFileSync(loadFile, '89 18')
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  writeFileSync(join(proj, 'README.md'), '# e2e\n')
  writeFileSync(join(fake, 'claude'), HEAVY_FAKE)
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
  const release = (tag: string): void => writeFileSync(join(fake, `release-${tag}`), '')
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

    // Two agents each start a full test run; the Mac is busy, so there is one slot.
    expect(
      await tool('conductor_spawn_session', {
        task: 'HEAVY-a run the suite',
        title: 'Suite A',
        now: true
      })
    ).toContain('Started #101')
    await expect.poll(said, { timeout: 30_000 }).toContain('GRANTED-a')
    expect(
      await tool('conductor_spawn_session', {
        task: 'HEAVY-b run the suite',
        title: 'Suite B',
        now: true
      })
    ).toContain('Started #102')
    await expect.poll(said, { timeout: 20_000 }).toContain('HEAVY-b run the suite')
    await page.waitForTimeout(1500)
    expect(said()).not.toContain('GRANTED-b')
    // Not on the card yet: a wait shows only after 10 s (a short queue never flashes).
    const early = await page.evaluate((ws) => window.cove.conductorGet(ws), wsId)
    expect(early!.sessions.find((s) => s.ticket === 102)!.slot).toBeUndefined()
    await page.waitForTimeout(10_000)

    // The state says so: #102 waits for the slot, #101 holds it.
    const st = await page.evaluate((ws) => window.cove.conductorGet(ws), wsId)
    const b = st!.sessions.find((s) => s.ticket === 102)!
    const a = st!.sessions.find((s) => s.ticket === 101)!
    expect(b.slot?.state).toBe('waiting')
    expect(a.slot?.state).toBe('running')
    expect(st!.load?.line).toBe('Mac busy · 1 agent waiting for a build slot')

    // The person sees it: the header line, and B's pill says it waits, not "Working".
    await page.getByTestId('sidebar-conductor-row').first().locator('.sidebar-conductor-name').click()
    await expect(page.getByTestId('conductor-main-here')).toBeVisible({ timeout: 10_000 })
    // One status line in the header (#129's numbers line is gone: its numbers are in the popover).
    const status = page.locator('.cd-list [data-testid="conductor-mac-busy"]')
    await expect(status).toHaveAttribute(
      'aria-label',
      'Mac busy · 1 build waiting · 1/1 build slots',
      { timeout: 15_000 }
    )
    await expect(page.getByTestId('mac-load')).toHaveCount(0)
    await status.click()
    const pop = page.getByTestId('mac-status-pop')
    await expect(pop).toContainText('Build slots1 of 1 in use')
    await expect(pop).toContainText('Waiting for a build slot 1')
    await expect(pop).toContainText('#102 Suite B · tests')
    await expect(pop).toContainText('#101 Suite A · tests')
    await status.click()
    await expect(pop).toHaveCount(0)
    const cardB = page.locator('[data-testid="conductor-session"]', { hasText: 'Suite B' })
    await expect(cardB.getByTestId('conductor-pill')).toHaveAttribute(
      'title',
      /Waiting for a build slot/
    )
    // A slim row: its "Run now" shows once the pointer rests on it.
    await cardB.hover()
    await expect(cardB.getByTestId('conductor-slot')).toBeVisible()
    const cardA = page.locator('[data-testid="conductor-session"]', { hasText: 'Suite A' })
    await expect(
      cardA.locator('[data-testid=conductor-pill][title^="Waiting for a build slot"]')
    ).toHaveCount(0)
    if (process.env.SHOTS) {
      const dir = join(__dirname, '..', '..', '..', '.superagent', 'conductor-load')
      mkdirSync(dir, { recursive: true })
      for (const theme of ['light', 'dark'] as const) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
        await page.waitForTimeout(400)
        await page.screenshot({ path: join(dir, `slot-waiting-${theme}.png`) })
      }
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
    }
    // An opened agent: the line under the fleet strip, and its header pill.
    await cardB.locator('.cr-open').click()
    await expect(page.getByTestId('conductor-inspector').getByTestId('agent-status')).toHaveText(
      'Waiting for a build slot'
    )
    await expect(
      page.getByTestId('conductor-inspector').getByTestId('conductor-mac-busy')
    ).toHaveText('Mac busy · 1 agent waiting for a build slot')
    if (process.env.SHOTS) {
      const dir = join(__dirname, '..', '..', '..', '.superagent', 'conductor-load')
      for (const theme of ['light', 'dark'] as const) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
        await page.waitForTimeout(400)
        await page.screenshot({ path: join(dir, `slot-opened-${theme}.png`) })
      }
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
    }
    await page.getByTestId('conductor-inspector-back').click()

    // Main's next message carries the Mac's lines: the load, who runs and who waits.
    const main = page.locator('textarea.easy-input').first()
    await main.fill('STATUS-CHECK where are we')
    await main.press('Enter')
    await expect.poll(said, { timeout: 20_000 }).toContain('STATUS-CHECK')
    const toMain = said()
      .split('---')
      .find((m) => m.includes('STATUS-CHECK'))!
    expect(toMain).toContain('Mac load 89.0 on 18 cores (4.9×) — busy: hold new spawns.')
    expect(toMain).toMatch(
      /Heavy now: running #101 tests <1m; waiting for a build slot #102 tests <1m\./
    )

    // A finishes: its slot goes to B, and the waiting line is gone.
    release('a')
    await expect.poll(said, { timeout: 30_000 }).toContain('GRANTED-b')
    await expect(
      cardB.locator('[data-testid=conductor-pill][title^="Waiting for a build slot"]')
    ).toHaveCount(0)
    await expect(page.locator('.cd-list [data-testid="conductor-mac-busy"]')).toHaveAttribute(
      'aria-label',
      'Mac busy · 1/1 build slots',
      { timeout: 15_000 }
    )
    release('b')
  } finally {
    await app.close()
  }
})
