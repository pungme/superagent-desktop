import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NO_KEYCHAIN } from './stand-in'

/**
 * The watchdog (2026-12-17): an agent that stopped on an error is carried on by Superagent itself,
 * with a growing pause, and the card says so ("Carried on after an error, 2nd try"); one the person
 * set aside (Later), one with nudges switched off, and chats that never ran are left alone; the
 * Conductor's heartbeat lists what was carried on. 17 agents, real app, stand-in `claude` whose
 * ERR-A / ERR-B / ERR-C agents fail with an API error until the ten automatic retries are used up
 * (about 3 minutes) and once more. Slow by design (then back-off 1 min, then 2): about 8 minutes. SHOT=<folder> saves pictures.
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
const ri = args.indexOf('--resume')
const sid = ri >= 0 ? args[ri + 1] : 's-' + process.pid
out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5-5', tools: [] })
// Which agent this conversation is, and how often it failed, over all its processes.
const keep = process.env.FAKE_LOG + '.' + sid
let { tag, fails } = fs.existsSync(keep) ? JSON.parse(fs.readFileSync(keep, 'utf8')) : { tag: 'other', fails: 0 }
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
    n++
    const m = /ERR-[ABC]/.exec(text)
    if (m) tag = m[0]
    fs.appendFileSync(process.env.FAKE_LOG, tag + '|' + n + '|' + text + '\\n---\\n')
    const say = (t) => out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: t }] } })
    out({ type: 'assistant', message: { id: 'u' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: 'tu' + n + Math.random(), name: 'Read', input: { file_path: '/tmp/x' + n } }] } })
    // Eleven runs fail before the automatic retries (model-recovery.ts) pause: only then does an agent
    // stop, and only the watchdog can carry it on. Each of its tries is two runs (the message, and once
    // more), so fifteen failures take its first two tries, and the third gets through.
    if (tag !== 'other' && fails < 15) {
      fs.writeFileSync(keep, JSON.stringify({ tag, fails: fails + 1 }))
      fails++
      say('API Error: 500 {"type":"error","error":{"type":"api_error","message":"Internal server error"}}')
      out({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'API Error: 500 Internal server error' })
    } else if (text.startsWith('[Superagent] heartbeat')) {
      say('[quiet]')
      out({ type: 'result', subtype: 'success', is_error: false, result: 'done' })
    } else {
      say('Fixed it. All checks pass.\\n\\nDONE')
      out({ type: 'result', subtype: 'success', is_error: false, result: 'done' })
    }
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


const TITLES = [
  'UI/UX polish pass on every screen of the advertiser portal', 'WD-255 Invoicing', 'Creator Discovery',
  'Advance targeting (followers and viewscore)', 'WD-375 Wallet', 'analytics', 'monitoring',
  'WD-404 Downpayment flow', 'Cosnova requirements', 'General improvements 4', 'WD-412 Campaign list crash',
  'WD-418 Payouts', 'Brand safety review', 'WD-421 Onboarding copy'
]

const shot = async (page: Page, name: string): Promise<void> => {
  if (!process.env.SHOT) return
  mkdirSync(process.env.SHOT, { recursive: true })
  await page.screenshot({ path: join(process.env.SHOT, `${name}.png`) })
}

test('the watchdog carries on a stopped agent, leaves the set-aside ones alone, and the heartbeat says so', async () => {
  test.setTimeout(1_200_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-dog-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-dog-proj-'))
  const fake = mkdtempSync(join(tmpdir(), 'cove-dog-cli-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-dog-home-'))
  const log = join(fake, 'messages.log')
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  writeFileSync(join(proj, 'README.md'), '# e2e\n')
  writeFileSync(join(fake, 'claude'), FAKE)
  writeFileSync(log, '')
  chmodSync(join(fake, 'claude'), 0o755)
  const urlFile = join(data, 'mcp-url.txt')
  const app = await electron.launch({
    args: [...NO_KEYCHAIN, join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_PROJECT: proj,
      COVE_E2E_MCP_URL_FILE: urlFile,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      COVE_E2E_HEARTBEAT_MS: '20000',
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
    await page.setViewportSize({ width: 1440, height: 900 })
    await expect.poll(() => existsSync(urlFile)).toBe(true)
    mcpUrl = readFileSync(urlFile, 'utf8')
    const made = await page.evaluate(async (names) => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === 'e2e-project')!
      const ids: string[] = []
      for (const n of names) {
        const id = await window.cove.chatCreate(w.id)
        await window.cove.chatUpdate(id, { title: n })
        ids.push(id)
      }
      const st = await window.cove.conductorEnable(w.id, ids)
      return { ws: w.id, ids, main: st!.chatId }
    }, TITLES)
    wsId = made.ws
    mainId = made.main
    type Row = { chatId: string; ticket: number | null; title: string; keepNote?: string }
    const sessions = (): Promise<Row[]> =>
      page.evaluate(async (id) => (await window.cove.conductorGet(id))!.sessions as never, wsId)

    // A fails and is revived. B is set aside (Later) right after it started, C has nudges off.
    await tool('conductor_spawn_session', { task: 'ERR-A fix the invoice export.', title: 'Invoice export fix', newTopic: 'separate test agent' })
    await tool('conductor_spawn_session', { task: 'ERR-B fix the payout rounding.', title: 'Payout rounding fix', newTopic: 'separate test agent' })
    await tool('conductor_spawn_session', { task: 'ERR-C fix the wallet top-up.', title: 'Wallet top-up fix', newTopic: 'separate test agent' })
    await expect.poll(async () => (await sessions()).filter((r) => /fix$/.test(r.title)).length, { timeout: 20_000 }).toBeGreaterThanOrEqual(3)
    const rows = await sessions()
    const by = (t: string): Row => rows.find((r) => r.title.includes(t))!
    const A = by('Invoice export fix')
    const B = by('Payout rounding fix')
    const C = by('Wallet top-up fix')
    await tool('conductor_mark_session', { ticket: B.ticket, state: 'later', note: 'Set aside by the person' })
    await page.evaluate(([w, c]) => window.cove.conductorSetKeepGoing(w, c, false), [wsId, C.chatId])
    // One agent is waiting on CI by hand, so the heartbeat has something to say.
    await tool('conductor_mark_session', { ticket: rows.find((r) => r.title === TITLES[4])!.ticket, state: 'waiting', why: 'CI', note: 'Waiting on CI' })

    // The card in the real list.
    await page.getByTestId('sidebar-conductor-row').first().locator('.sidebar-conductor-name').click()
    await expect(page.getByTestId('conductor-main-here')).toBeVisible({ timeout: 10_000 })

    // The retries run out (~3 min). First revival (~1 min later): "Carried on after an error". Second (~2 min later): "2nd try".
    const noteOf = async (id: string): Promise<string> => (await sessions()).find((r) => r.chatId === id)?.keepNote ?? ''
    await expect.poll(() => noteOf(A.chatId), { timeout: 400_000, intervals: [2000] }).toMatch(/^Carried on after an error/)
    await expect.poll(() => noteOf(A.chatId), { timeout: 360_000, intervals: [2000] }).toBe('Carried on after an error, 2nd try')

    const card = page.locator(`.cr[data-chat="${A.chatId}"]`)
    await expect(card.getByTestId('conductor-kept')).toHaveText('Carried on after an error, 2nd try')
    await card.scrollIntoViewIfNeeded()
    await expect(card).not.toHaveClass(/slim/)
    await expect(card.getByTestId('conductor-kept')).toBeVisible()
    // The quiet line is not the amber warning one.
    await expect(card.getByTestId('conductor-kept')).not.toHaveClass(/warn/)
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => { document.documentElement.setAttribute('data-theme', t); void (window.cove as unknown as { setTheme?: (x: string) => void }).setTheme?.(t) }, theme)
      await page.mouse.move(5, 5)
      await page.waitForTimeout(900)
      await shot(page, `watchdog-cards-${theme}`)
      if (process.env.SHOT) await card.screenshot({ path: join(process.env.SHOT, `watchdog-card-${theme}.png`) })
    }

    // The heartbeat lists it (20 s of quiet in this test build).
    await expect
      .poll(() => readFileSync(log, 'utf8'), { timeout: 240_000, intervals: [2000] })
      .toMatch(/\[Superagent\] heartbeat[\s\S]*watchdog carried on by itself: #\d+ "[^"]*Invoice export fix": Carried on after an error/)
    const said = readFileSync(log, 'utf8')
    const beat = said.split('---\n').find((b) => b.includes('[Superagent] heartbeat') && b.includes('watchdog'))!
    if (process.env.SHOT) writeFileSync(join(process.env.SHOT, 'heartbeat.txt'), beat)

    // Who got [Conductor] messages: only A. B (Later), C (nudges off) and the 14 chats that never ran: none.
    const blocks = said.split('---\n').filter((b) => /\|\d+\|\[Conductor\] Continue from where you stopped/.test(b))
    const per = (tag: string): number => blocks.filter((b) => b.startsWith(tag + '|')).length
    expect(per('ERR-A')).toBeGreaterThanOrEqual(2)
    expect(per('ERR-B')).toBe(0)
    expect(per('ERR-C')).toBe(0)
    expect(blocks.filter((b) => b.startsWith('other|'))).toHaveLength(0)
    // The pause grew: not a third message within a minute of the second.
    // (Counted in the app's own log: a retry hands the same message to a new process once more.)
    const resumes = readFileSync(join(data, 'agents.log'), 'utf8').split('\n').filter((l) => l.includes(`conductor-stall ${A.chatId.slice(0, 8)} resumed:`))
    expect(resumes.length).toBeGreaterThanOrEqual(2)
    expect(resumes.length).toBeLessThanOrEqual(3)
    expect(Date.parse(resumes[1].split(' ')[0]) - Date.parse(resumes[0].split(' ')[0])).toBeGreaterThanOrEqual(119_000)

    // The heartbeat is a notice to Main and is not drawn in its chat, so its text is drawn here,
    // in the app's own window, in both themes (the part after the state block).
    const text = beat.slice(beat.indexOf('[Superagent] heartbeat'))
    for (const theme of ['light', 'dark']) {
      await page.evaluate(([t, th]) => {
        document.documentElement.setAttribute('data-theme', th)
        void (window.cove as unknown as { setTheme?: (x: string) => void }).setTheme?.(th)
        let el = document.getElementById('hb-shot')
        if (!el) {
          el = document.createElement('div')
          el.id = 'hb-shot'
          document.body.appendChild(el)
        }
        el.setAttribute('style', 'position:fixed;inset:60px 120px;z-index:99999;overflow:auto;padding:28px 32px;border-radius:14px;background:' + (th === 'dark' ? '#1d1e23;color:#ececf0;border:1px solid #3a3b42' : '#ffffff;color:#1a1a1e;border:1px solid #d8d8de') + ';font:14px/1.55 -apple-system,system-ui;white-space:pre-wrap;box-shadow:0 12px 40px rgba(0,0,0,.25)')
        el.textContent = 'What the Conductor receives as its heartbeat (Superagent to Main):\n\n' + t
      }, [text, theme])
      await page.waitForTimeout(500)
      await shot(page, `watchdog-heartbeat-${theme}`)
    }
  } finally {
    await app.close()
  }
})
