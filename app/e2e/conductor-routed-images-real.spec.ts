import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * WD-79, 2026-12-02, on a COPY of the real stores (COVE_PERF_DATA, cloned with `cp -c`): the person
 * sent Main a screenshot of the "Invite spencerx" dialog with "if no campaign, have CTA for user to
 * create campaign"; Main forwarded it with conductor_send_to_session and the agent's chat showed only
 * the raw path. Now:
 *  1. the old receipt in the real Main chat shows the picture as a thumbnail (its path auto-detected);
 *  2. the person pastes the picture into Main's composer and sends it; a stand-in Main routes it
 *     with conductor_send_to_session { images: [<the saved path>] } over its real MCP config; the
 *     "Sent to" receipt shows the thumbnail; the agent's chat shows the picture as an attachment and
 *     no raw path; the stand-in agent receives an image block.
 * ROUTED_SHOTS=<folder> saves light and dark. ROUTED_IMAGE = the picture (default: the real one).
 * Launched through quiet-launch.cjs.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.ROUTED_SHOTS
const PROJECT = process.env.ROUTED_PROJECT ?? 'wepush'
const KEY = process.env.ROUTED_KEY ?? 'WD-79'
const IMAGE =
  process.env.ROUTED_IMAGE ??
  join(
    process.env.COVE_E2E_REAL_TMPDIR ?? tmpdir(),
    'superagent-pasted',
    'paste-1796223025632-0b82998c.png'
  )
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

// One stand-in for every chat. Main (the message is the person's own words with a picture): calls
// conductor_send_to_session through the MCP config it was started with, as Claude Code would, and
// says so in stream-json. A worker: logs what it got (text + image blocks) and answers.
const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
const cfgAt = args.indexOf('--mcp-config')
let mcp = null
try { mcp = Object.values(JSON.parse(fs.readFileSync(args[cfgAt + 1], 'utf8')).mcpServers)[0].url } catch {}
out({ type: 'system', subtype: 'init', session_id: 's-' + process.pid, model: 'claude-opus-5-5', tools: [] })
async function call(name, a) {
  const r = await fetch(mcp, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: a } }) })
  const t = await r.text()
  const j = JSON.parse(t.startsWith('{') ? t : t.split('\\n').find((l) => l.startsWith('data: ')).slice(6))
  return (j.result?.content ?? []).map((c) => c.text || '').join('\\n') || j.error?.message || ''
}
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
    let msg; try { msg = JSON.parse(line) } catch { continue }
    if (msg.type !== 'user') continue
    const parts = typeof msg.message.content === 'string' ? [{ type: 'text', text: msg.message.content }] : msg.message.content
    const text = parts.map((p) => p.text || '').join('')
    const imgs = parts.filter((p) => p.type === 'image')
    const pics = imgs.length
    const bytes = imgs[0] ? Buffer.from(imgs[0].source.data, 'base64').length : 0
    fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ pid: process.pid, cwd: process.cwd(), pics, bytes, text: text.slice(-1500) }) + '\\n')
    const person = text.includes('have CTA for user to create campaign') && !text.includes('One more from Pung')
    const note = text.slice(text.lastIndexOf('[The user attached'))
    const shot = (note.match(/\\/[^\\s\\]]*superagent-pasted\\/[^\\s\\]]+\\.png/) || [])[0]
    if (person && shot && mcp) {
      const input = { key: process.env.ROUTE_KEY, text: 'One more from Pung, with a screenshot of the "Invite spencerx" dialog: "if no campaign, have CTA for user to create campaign". When the advertiser has no running campaign to pick, show a clear empty state with a "Create campaign" button.', images: [shot] }
      const id = 'toolu_' + Date.now()
      out({ type: 'assistant', message: { id: 'a1' + id, role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id, name: 'mcp__cove-browser__conductor_send_to_session', input }] } })
      call('conductor_send_to_session', input).then((res) => {
        fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ routed: res }) + '\\n')
        out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: res }] }] } })
        out({ type: 'assistant', message: { id: 'a2' + id, role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Sent it to ' + process.env.ROUTE_KEY + ' with your screenshot.' }] } })
        out({ type: 'result', subtype: 'success', is_error: false, result: 'done' })
      })
      continue
    }
    out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: pics ? 'I can see the picture: the invite dialog.' : 'Noted.' }] } })
    out({ type: 'result', subtype: 'success', is_error: false, result: 'done' })
  }
})
`

test.skip(!DATA, 'set COVE_PERF_DATA')

async function shots(page: Page, name: string): Promise<void> {
  if (!OUT) return
  mkdirSync(OUT, { recursive: true })
  for (const dark of [false, true]) {
    await page.evaluate(
      (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
      dark
    )
    await page.waitForTimeout(400)
    await page.screenshot({ path: join(OUT, `${name}-${dark ? 'dark' : 'light'}.png`) })
  }
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
}

test('real data: a picture the person sent goes to the agent as a picture', async () => {
  test.setTimeout(300_000)
  expect(existsSync(IMAGE), `the picture ${IMAGE}`).toBe(true)
  const fake = mkdtempSync(join(tmpdir(), 'cove-routed-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const log = join(fake, 'log.jsonl')
  writeFileSync(log, '')
  const data = mkdtempSync(join(tmpdir(), 'cove-routed-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const launcher = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), launcher)
  const app = await electron.launch({
    args: [launcher],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      FAKE_LOG: log,
      ROUTE_KEY: KEY,
      NODE_ENV: 'production'
    }
  })
  const entries = (): { pics?: number; bytes?: number; text?: string; routed?: string }[] =>
    readFileSync(log, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l))
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, {
      timeout: 30_000
    })
    await page.waitForTimeout(2500)

    // 1. The receipt already in the real chat: its path is now a thumbnail.
    const scroller = page.locator('.easy-scroll:visible').first()
    const box = (await scroller.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    const old = page.locator('[data-testid=receipt]:visible').filter({ hasText: 'Invite spencerx' })
    let found = false
    for (let k = 0; k < 200 && !found; k++) {
      if (await old.count()) found = true
      else {
        await page.mouse.wheel(0, -500)
        await page.waitForTimeout(120)
      }
    }
    // A newer data copy no longer holds the old receipt: then only part 2 runs.
    if (found) {
      await old.first().scrollIntoViewIfNeeded()
      await expect(old.first().locator('[data-testid=receipt-pic] img')).toHaveCount(1, {
        timeout: 15_000
      })
      expect(await old.first().innerText()).not.toContain('superagent-pasted')
      await shots(page, 'routed-old-receipt')
    }

    // 2. The person pastes the picture into Main and sends it.
    const bytes = readFileSync(IMAGE).toString('base64')
    const input = page.locator('textarea:visible').first()
    await input.click()
    await page.evaluate(async (b64) => {
      const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
      const dt = new DataTransfer()
      dt.items.add(new File([bin], 'shot.png', { type: 'image/png' }))
      document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true }))
    }, bytes)
    await page.waitForTimeout(500)
    await input.fill('if no campaign, have CTA for user to create campaign')
    await shots(page, 'routed-1-person-attaches')
    await input.press('Enter')

    await expect
      .poll(() => entries().find((e) => e.routed)?.routed ?? '', { timeout: 60_000 })
      .toMatch(/Sent to .*picture attached/)
    const routed = entries().find((e) => e.routed)!.routed!
    console.log('ROUTED', routed)
    // The agent got the picture as an image block, and its words without the path.
    await expect
      .poll(() => entries().filter((e) => (e.text ?? '').includes('One more from Pung')).length, {
        timeout: 60_000
      })
      .toBeGreaterThan(0)
    const toAgent = entries().find((e) => (e.text ?? '').includes('One more from Pung'))!
    expect(toAgent.pics).toBe(1)
    expect(toAgent.bytes, 'the agent got the picture the person pasted').toBe(
      readFileSync(IMAGE).length
    )
    console.log(
      'AGENT GOT',
      JSON.stringify({ pics: toAgent.pics, tail: toAgent.text?.slice(-400) })
    )

    // The new receipt in Main shows the thumbnail.
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    for (let k = 0; k < 10; k++) await page.mouse.wheel(0, 5000)
    const fresh = page
      .locator('[data-testid=receipt]:visible')
      .filter({ hasText: 'Create campaign' })
      .last()
    await expect(fresh).toBeVisible({ timeout: 30_000 })
    await expect(fresh.locator('[data-testid=receipt-pic] img')).toHaveCount(1, { timeout: 15_000 })
    await page.waitForTimeout(800)
    await shots(page, 'routed-2-main-receipt')

    // The agent's chat: the message with the picture as an attachment, no raw path.
    await fresh.locator('.easy-receipt-agent').first().click()
    await page.waitForTimeout(2500)
    const bubble = page
      .locator('.easy-msg.easy-user:visible')
      .filter({ hasText: 'One more from Pung' })
      .last()
    await expect(bubble).toBeVisible({ timeout: 30_000 })
    await bubble.scrollIntoViewIfNeeded()
    expect(await bubble.innerText()).not.toContain('superagent-pasted')
    await expect(bubble.locator('img')).not.toHaveCount(0, { timeout: 15_000 })
    await page.waitForTimeout(800)
    // The Conductor's own words are marked, not drawn as the person's dark bubble.
    await expect(bubble).toHaveClass(/easy-from-conductor/)
    await expect(bubble.locator('.easy-from-conductor-label')).toHaveText(/From the Conductor/)
    await shots(page, 'routed-3-agent-chat')
  } finally {
    await app.close()
    for (const d of [fake, data]) rmSync(d, { recursive: true, force: true })
  }
})
