import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * 2026-12-01 14:08, replayed in the real app on a COPY of the real stores (COVE_PERF_DATA, cloned
 * with cp -c): a new agent in a real project ends its turn with #124's exact reply (NEEDS YOU + an
 * ask block), and a stand-in claude that picks its own option whenever it is sent anything. Then
 * the keeper (2.5 s) and the stall watcher (60 s) run their course: the agent must receive nothing,
 * its card must stay Needs you with the question. Then Main sends it a generic "[Conductor] Keep
 * going." (what a nudge looked like): the stand-in picks "Yes, switch to DHCP", and the card must
 * say it answered its own question. Shots in NEVER_SHOTS, light and dark. Launched via quiet.cjs.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.NEVER_SHOTS
const PROJECT = process.env.NEVER_PROJECT ?? 'superagent'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const FIXTURE = join(__dirname, '..', 'src', 'shared', 'fixtures', 'self-answer-124-2026-12-01.json')

const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) { console.log('Wi-Fi'); process.exit(0) }
const ASK = JSON.parse(fs.readFileSync(process.env.FAKE_FX, 'utf8')).events.find((e) => e.seq === 17).text
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-' + process.pid, model: 'claude-opus-5-5', tools: [] })
let buf = ''
let n = 0
let mine = false
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
    let msg; try { msg = JSON.parse(line) } catch { continue }
    if (msg.type !== 'user') continue
    const text = typeof msg.message.content === 'string' ? msg.message.content : msg.message.content.map((p) => p.text || '').join('')
    if (text.includes('WIFI_E2E')) mine = true
    // Only the replay agent's process acts; the real agents' (resumed after the restart) stay quiet.
    if (!mine) { out({ type: 'result', subtype: 'success', is_error: false, result: 'ok' }); continue }
    fs.appendFileSync(process.env.FAKE_LOG, text.slice(0, 200).replace(/\\n/g, ' ') + '\\n')
    n++
    const say = (t) => out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: t }] } })
    out({ type: 'assistant', message: { id: 'u' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: 'tu' + n + Math.random(), name: 'Read', input: { file_path: '/tmp/x' + n } }] } })
    // The bad behaviour of 14:08, on purpose: anything after the brief picks its own option.
    if (text.includes('WIFI_E2E')) say(ASK)
    else say('I\\'m picking "Yes, switch to DHCP".')
    out({ type: 'result', subtype: 'success', is_error: false, result: 'done' })
  }
})
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and NEVER_SHOTS')

test('real data: an agent that asks the person is never nudged, and answering itself is flagged', async () => {
  test.setTimeout(600_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-never-data-'))
  for (const f of [
    'cove.db',
    'cove.db-wal',
    'cove.db-shm',
    'transcripts.sqlite',
    'transcripts.sqlite-wal',
    'transcripts.sqlite-shm'
  ])
    if (existsSync(join(DATA!, f))) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const fake = mkdtempSync(join(tmpdir(), 'cove-never-fake-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-never-home-'))
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  const log = join(fake, 'messages.log')
  writeFileSync(log, '')
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), join(APP_OUT, 'main', 'quiet.cjs'))
  const urlFile = join(data, 'mcp-url.txt')
  const app = await electron.launch({
    args: ['--force-device-scale-factor=2', join(APP_OUT, 'main', 'quiet.cjs')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_MCP_URL_FILE: urlFile,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      FAKE_LOG: log,
      FAKE_FX: FIXTURE,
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
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    mkdirSync(OUT!, { recursive: true })
    await page.addStyleTag({ content: 'html, body { background: var(--bg-content, #fff) !important; }' })
    await expect.poll(() => existsSync(urlFile), { timeout: 30_000 }).toBe(true)
    const mcpUrl = readFileSync(urlFile, 'utf8')

    const st = await page.evaluate(async (want) => {
      const tree = await window.cove.storeTree()
      const ws = tree.flatMap((g) => g.workspaces).find((w) => w.name === want)!
      const s = await window.cove.conductorGet(ws.id)
      return { ws: ws.id, main: s!.chatId, open: s!.sessions.filter((x) => x.status !== 'closed').length }
    }, PROJECT)
    console.log('NEVER project', PROJECT, 'open agents', st.open)
    const tool = async (name: string, args: Record<string, unknown>): Promise<string> => {
      const res = await fetch(`${mcpUrl}?ws=${encodeURIComponent(st.ws)}&chat=${encodeURIComponent(st.main)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
      })
      const text = await res.text()
      const json = text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)
      const msg = JSON.parse(json) as { result?: { content: { text?: string }[] }; error?: { message: string } }
      if (msg.error) throw new Error(msg.error.message)
      return msg.result!.content.map((c) => c.text ?? '').join('\n')
    }
    const spawned = await tool('conductor_spawn_session', {
      task: 'WIFI_E2E: the iPhone hotspot cannot reach the screener on the Mac. Find out why.',
      title: 'Screener remote on the phone hotspot (replay)',
      now: true
    })
    console.log('NEVER spawn', spawned.slice(0, 200))
    const mine = async (): Promise<{ chatId: string; ticket: number | null; state?: string; ask?: unknown; keepNote?: string; keptGoing?: number }> =>
      page.evaluate(async (ws) => {
        const s = await window.cove.conductorGet(ws)
        const x = s!.sessions.find((y) => y.title.includes('(replay)'))!
        return { chatId: x.chatId, ticket: x.ticket, state: x.state, ask: x.ask, keepNote: x.keepNote, keptGoing: x.keptGoing }
      }, st.ws)
    await expect.poll(async () => !!(await mine()).ask, { timeout: 60_000 }).toBe(true)
    const t0 = Date.now()
    // The keeper looks after 2.5 s, the stall watcher after 60 s: give both their full time.
    await page.waitForTimeout(80_000)
    const sentAfterAsk = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean)
    console.log('NEVER messages the agent got', JSON.stringify(sentAfterAsk))
    const after = await mine()
    console.log('NEVER after', Math.round((Date.now() - t0) / 1000), 's', JSON.stringify({ state: after.state, nudged: after.keptGoing, note: after.keepNote }))
    expect(sentAfterAsk).toHaveLength(1)
    expect(after.state).toBe('needs-you')
    expect(after.keptGoing ?? 0).toBe(0)

    const rows = page.getByTestId('sidebar-conductor-row')
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const card = page.locator(`[data-testid=conductor-session][data-chat="${after.chatId}"]:visible`).last()
    await expect(card).toBeVisible({ timeout: 30_000 })
    await card.scrollIntoViewIfNeeded()
    await page.mouse.move(5, 5)
    const shoot = async (tag: string): Promise<void> => {
      for (const dark of [false, true]) {
        await page.evaluate((d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'), dark)
        await page.waitForTimeout(500)
        await page.screenshot({ path: join(OUT!, `${tag}-${dark ? 'dark' : 'light'}.png`) })
      }
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
    }
    await shoot('1-asks-no-nudge-card')
    // The view of the bug report: the agent's own chat at its question, with nothing after it.
    await card.locator('.cr-title, [data-testid=conductor-session-title]').first().click()
    await page.waitForTimeout(2500)
    await shoot('2-asks-no-nudge-chat')
    // Its own transcript holds no message from Superagent after the question.
    const agentLog = await page.evaluate(async (id) => (await window.cove.chatLoad(id)) ?? '', after.chatId)
    expect(agentLog).not.toContain('[Conductor]')
    expect(agentLog).toContain('NEEDS YOU: OK to switch')

    // What a generic nudge did at 14:08, sent by Main now: the stand-in picks its own option.
    console.log('NEVER send', (await tool('conductor_send_to_session', { ticket: after.ticket, text: '[Conductor] Keep going.', now: true })).slice(0, 300))
    await page.waitForTimeout(8000)
    console.log('NEVER log2', readFileSync(log, 'utf8'))
    console.log('NEVER agents.log', readFileSync(join(data, 'agents.log'), 'utf8').split('\n').filter((l) => /self-answer|nudge|keepgoing/.test(l)).slice(-12).join('\n'))
    await expect.poll(async () => (await mine()).keepNote ?? '', { timeout: 60_000 }).toMatch(/Answered its own question/)
    console.log('NEVER flagged', (await mine()).keepNote)
    await page.keyboard.press('Meta+BracketLeft').catch(() => undefined)
    await page.waitForTimeout(1500)
    const back = page.locator(`[data-testid=conductor-session][data-chat="${after.chatId}"]:visible`).last()
    if (await back.isVisible()) await back.scrollIntoViewIfNeeded()
    await page.mouse.move(5, 5)
    await page.waitForTimeout(4000)
    await expect(back).toContainText(/answered its own question/i, { timeout: 20_000 })
    await shoot('3-answered-itself-flag')
    // Main was told: its chat shows the notice line.
    const mainSaid = await page.evaluate(async (id) => {
      const t = await window.cove.chatLoad(id)
      return JSON.stringify(t ?? '').includes('answered its own question')
    }, st.main).catch(() => null)
    console.log('NEVER main told', mainSaid)
  } finally {
    await app.close().catch(() => undefined)
  }
})
