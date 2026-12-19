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
 * 2026-12-19, on a COPY of the real stores (COVE_PERF_DATA, cloned with `cp -c`): the person asked
 * the superagent Conductor "why is this not centered" with a screenshot of opencrew's landing page.
 * Main tried a new chat in opencrew (silent 300 s on an approval card), then app_send_message (a card
 * the person declined). Now Main hands it to opencrew's Conductor with conductor_hand_to_project over
 * its real MCP config: no card, an answer at once, and opencrew's Main gets the person's words with
 * the picture as a real image block, drawn as their message with a quiet "From the superagent
 * Conductor" line. HANDOVER_SHOTS=<folder> saves light and dark. HANDOVER_IMAGE = the picture.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.HANDOVER_SHOTS
const FROM = process.env.HANDOVER_FROM ?? 'superagent'
const TO = process.env.HANDOVER_TO ?? 'opencrew'
const IMAGE = process.env.HANDOVER_IMAGE ?? ''
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const SPACE = process.env.HANDOVER_SPACE ?? 'Default'
const WORDS = 'why is this not centered'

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
    const bytes = imgs[0] ? Buffer.from(imgs[0].source.data, 'base64').length : 0
    fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ pid: process.pid, pics: imgs.length, bytes, text: text.slice(-1500) }) + '\\n')
    const handed = text.includes('[From the ')
    const note = text.slice(text.lastIndexOf('[The user attached'))
    const shot = (note.match(/\\/[^\\s\\]]*superagent-pasted\\/[^\\s\\]]+\\.png/) || [])[0]
    if (!handed && text.includes(${JSON.stringify(WORDS)}) && mcp) {
      const input = { project: process.env.HANDOVER_TO, text: ${JSON.stringify(WORDS)}, images: shot ? [shot] : [] }
      const id = 'toolu_' + Date.now()
      out({ type: 'assistant', message: { id: 'a1' + id, role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id, name: 'mcp__cove-browser__conductor_hand_to_project', input }] } })
      const t0 = Date.now()
      call('conductor_hand_to_project', input).then((res) => {
        fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ handed: res, ms: Date.now() - t0 }) + '\\n')
        out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: res }] }] } })
        out({ type: 'assistant', message: { id: 'a2' + id, role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: "Sent to " + process.env.HANDOVER_TO + "'s Conductor." }] } })
        out({ type: 'result', subtype: 'success', is_error: false, result: 'done' })
      })
      continue
    }
    out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: handed ? 'On it: I can see your screenshot of the landing page.' : 'Noted.' }] } })
    out({ type: 'result', subtype: 'success', is_error: false, result: 'done' })
  }
})
`

test.skip(!DATA || !IMAGE, 'set COVE_PERF_DATA and HANDOVER_IMAGE')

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

async function openConductor(page: Page, name: string): Promise<void> {
  // The real data may have another workspace in front: show the one that holds this project.
  if (
    !(await page
      .locator('.sidebar-conductor-name')
      .filter({ hasText: new RegExp(`^\\s*${name}\\s*$`) })
      .count())
  ) {
    await page.getByTestId('workspace-switcher').click()
    await page.locator('.ws-switch-pick').filter({ hasText: SPACE }).first().click()
    await page.waitForTimeout(1500)
  }
  const rows = page.getByTestId('sidebar-conductor-row')
  await expect(rows.first()).toBeVisible({ timeout: 30_000 })
  const row = rows
    .locator('.sidebar-conductor-name')
    .filter({ hasText: new RegExp(`^\\s*${name}\\s*$`) })
    .first()
  await row
    .waitFor({ timeout: 30_000 })
    .catch(async () =>
      console.log(
        'CONDUCTORS',
        JSON.stringify(await page.locator('.sidebar-conductor-name').allInnerTexts())
      )
    )
  await row.click()
  await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, {
    timeout: 30_000
  })
  await page.waitForTimeout(2500)
}

async function toBottom(page: Page): Promise<void> {
  const box = (await page.locator('.easy-scroll:visible').first().boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  for (let k = 0; k < 10; k++) await page.mouse.wheel(0, 5000)
  await page.waitForTimeout(600)
}

test('real data: a message about another project goes to that project’s Conductor, picture and all', async () => {
  test.setTimeout(300_000)
  expect(existsSync(IMAGE), `the picture ${IMAGE}`).toBe(true)
  const fake = mkdtempSync(join(tmpdir(), 'cove-handover-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const log = join(fake, 'log.jsonl')
  writeFileSync(log, '')
  const data = mkdtempSync(join(tmpdir(), 'cove-handover-data-'))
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
      HANDOVER_TO: TO,
      NODE_ENV: 'production'
    }
  })
  const entries = (): {
    pics?: number
    bytes?: number
    text?: string
    handed?: string
    ms?: number
  }[] =>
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
    await openConductor(page, FROM)

    // The person pastes the screenshot into the superagent Conductor and asks.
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
    await input.fill(WORDS)
    await input.press('Enter')

    // Main's hand-off answers at once, no card.
    await expect
      .poll(() => entries().find((e) => e.handed)?.handed ?? '', { timeout: 60_000 })
      .toMatch(new RegExp(`Handed to ${TO}'s Conductor with the picture`))
    const handed = entries().find((e) => e.handed)!
    console.log('HANDED', handed.ms, 'ms:', handed.handed)
    expect(handed.ms!).toBeLessThan(20_000)
    await expect(page.locator('[data-testid=approval-what]:visible')).toHaveCount(0)

    // opencrew's Main got the person's words and the picture itself.
    await expect
      .poll(
        () =>
          entries().filter((e) => (e.text ?? '').includes(`[From the ${FROM} Conductor]`)).length,
        { timeout: 90_000 }
      )
      .toBeGreaterThan(0)
    const got = entries().find((e) => (e.text ?? '').includes(`[From the ${FROM} Conductor]`))!
    expect(got.pics).toBe(1)
    expect(got.bytes).toBe(readFileSync(IMAGE).length)
    expect(got.text).toContain(WORDS)
    const msg = got.text!.slice(got.text!.indexOf('[End of Conductor state]'))
    console.log('OPENCREW GOT', JSON.stringify(msg))
    // The words carry no path; the picture's own "[The user attached …]" note names its saved copy, as
    // for any picture the person sends (that Conductor passes it on to an agent with it).
    expect(msg.split('[The user attached')[0]).not.toContain('superagent-pasted')
    expect(msg).toContain('[The user attached an image')

    // The superagent Conductor: one line, and the hand-off step.
    await toBottom(page)
    await expect(
      page
        .locator('.easy-msg.easy-assistant:visible')
        .filter({ hasText: `Sent to ${TO}'s Conductor.` })
        .last()
    ).toBeVisible({ timeout: 30_000 })
    await shots(page, 'handover-1-from')

    // opencrew's Conductor: the person's own bubble with the picture and the quiet label.
    await openConductor(page, TO)
    await toBottom(page)
    const bubble = page.locator('.easy-msg.easy-user:visible').filter({ hasText: WORDS }).last()
    await expect(bubble).toBeVisible({ timeout: 30_000 })
    await expect(bubble.getByTestId('handover-label')).toHaveText(
      new RegExp(`From the ${FROM} Conductor`)
    )
    expect(await bubble.innerText()).not.toContain('[From the')
    await expect(bubble.locator('img')).not.toHaveCount(0, { timeout: 15_000 })
    await expect(bubble).not.toHaveClass(/easy-from-conductor/)
    await bubble.scrollIntoViewIfNeeded()
    await page.waitForTimeout(800)
    await shots(page, 'handover-2-to')
  } finally {
    await app.close()
    for (const d of [fake, data]) rmSync(d, { recursive: true, force: true })
  }
})
