import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, existsSync, readFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'
import { OWN_HOOK_JS } from '../src/test/own-app'

/**
 * The heavy-job gate on a COPY of the user's real stores (COVE_PERF_DATA: copies of cove.db and
 * transcripts.sqlite, cloned again here so the folder is never written). Real agents, a stand-in
 * `claude` whose turn runs `npx vitest run` through the real PreToolUse hook, and a fake load
 * (COVE_E2E_LOAD). Checks the 2026-11-30 rules (shared/load-policy.ts):
 *  1. load 4 on 18 cores (the complaint: 2 ran, 6 waited 7 min): six suites start at once;
 *  2. load 89 (the meltdown): one at a time, the card says "Waiting" only after 10 s;
 *  3. after 2 min the job runs anyway and the card says so.
 * SLOT_SHOTS=<folder> saves each state light and dark, and Settings → Advanced.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.SLOT_SHOTS
const PROJECT = process.env.SLOT_PROJECT ?? 'superagent'

const FAKE = `#!${process.execPath}
${OWN_HOOK_JS}const fs = require('fs'), path = require('path')
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) { console.log('Header'); process.exit(0) }
const sid = 's-' + Math.random().toString(36).slice(2)
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5-5', tools: [] })
const dir = path.dirname(process.env.FAKE_LOG)
async function heavy(tag) {
  const id = 'tu-' + tag
  out({ type: 'assistant', message: { id: 'h' + tag, role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'npx vitest run' } }] } })
  await fetch(ownHook() + '/PreToolUse', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-cove-workspace': process.env.COVE_WORKSPACE_ID || '' },
    body: JSON.stringify({ session_id: sid, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'npx vitest run' }, tool_use_id: id })
  })
  fs.appendFileSync(process.env.FAKE_LOG, 'GRANTED-' + tag + '\\n')
  while (!fs.existsSync(path.join(dir, 'release-' + tag))) await new Promise((r) => setTimeout(r, 200))
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } })
  out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Tests ran.' }] } })
  out({ type: 'result', subtype: 'success', is_error: false, result: 'done', session_id: sid })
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
    const m = text.match(/HEAVY-(\\w+)/)
    if (m) heavy(m[1])
  }
})
setInterval(() => {}, 1000)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and SLOT_SHOTS')

test('real data: the gate lets an idle Mac work, holds a melting one, never more than 2 min', async () => {
  test.setTimeout(420_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-slot-real-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const log = join(fake, 'log')
  const loadFile = join(fake, 'load')
  writeFileSync(loadFile, '4 18')
  const data = mkdtempSync(join(tmpdir(), 'cove-slot-real-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    if (existsSync(join(DATA!, f))) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  // 17+ agents on the list: the clone's closed agents are opened again (the clone only).
  execFileSync('/usr/bin/sqlite3', [
    join(data, 'cove.db'),
    'UPDATE chats SET conductorClosedAt = NULL WHERE conductorParentId IS NOT NULL'
  ])
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_MCP_URL_FILE: join(fake, 'mcp-url.txt'),
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      COVE_E2E_LOAD: loadFile,
      FAKE_LOG: log,
      NODE_ENV: 'production'
    }
  })
  const granted = (): string[] =>
    existsSync(log)
      ? [...readFileSync(log, 'utf8').matchAll(/GRANTED-(\w+)/g)].map((m) => m[1])
      : []
  const release = (tag: string): void => writeFileSync(join(fake, `release-${tag}`), '')
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    mkdirSync(OUT!, { recursive: true })
    const shots = async (name: string): Promise<void> => {
      for (const t of ['light', 'dark'] as const) {
        await page.evaluate((x) => document.documentElement.setAttribute('data-theme', x), t)
        await page.waitForTimeout(400)
        await page.screenshot({ path: join(OUT!, `${name}-${t}.png`) })
      }
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
    }
    const info = await page.evaluate(async (name) => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!
      const st = (await window.cove.conductorGet(w.id))!
      const live = st.sessions.filter((s) => s.status !== 'closed')
      return {
        ws: w.id,
        live: live.length,
        ids: live.filter((s) => s.status === 'idle').map((s) => ({ id: s.chatId, title: s.title }))
      }
    }, PROJECT)
    console.log('SLOT agents', info.live, 'idle', info.ids.length)
    expect(info.live).toBeGreaterThanOrEqual(17)

    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, {
      timeout: 30_000
    })
    const compact = page.getByTestId('conductor-compact')
    if (await compact.isVisible())
      await page.getByRole('button', { name: 'Browser', exact: true }).first().click()

    // 1. Load 4 on 18 cores: six full suites, all at once (the old gate ran 2, queued 4).
    const six = info.ids.slice(0, 6)
    for (const [i, a] of six.entries())
      await page.evaluate(
        ([c, t]) => void window.cove.conductorSend(c, `HEAVY-i${t} run the suite`),
        [a.id, i]
      )
    await expect.poll(() => granted().length, { timeout: 60_000 }).toBe(6)
    await page.waitForTimeout(11_000) // past the 10 s line: nobody waits, nothing shows
    const calm = await page.evaluate((ws) => window.cove.conductorGet(ws), info.ws)
    expect(calm!.sessions.filter((s) => s.slot?.state === 'waiting')).toHaveLength(0)
    expect(calm!.sessions.filter((s) => s.slot?.state === 'running').length).toBe(6)
    await page.mouse.move(5, 5)
    await shots('1-idle-six-running')
    for (let i = 0; i < 6; i++) release(`i${i}`)
    await page.waitForTimeout(3000)

    // 2. Load 89 (the meltdown): one at a time; the second shows as waiting only after 10 s.
    writeFileSync(loadFile, '89 18')
    const [a, b] = info.ids.slice(6, 8)
    await page.evaluate(
      ([c]) => void window.cove.conductorSend(c, 'HEAVY-ma run the suite'),
      [a.id]
    )
    await expect.poll(() => granted().includes('ma'), { timeout: 30_000 }).toBe(true)
    await page.evaluate(
      ([c]) => void window.cove.conductorSend(c, 'HEAVY-mb run the suite'),
      [b.id]
    )
    await page.waitForTimeout(4000)
    expect(granted()).not.toContain('mb')
    const early = await page.evaluate((ws) => window.cove.conductorGet(ws), info.ws)
    expect(early!.sessions.find((s) => s.chatId === b.id)!.slot).toBeUndefined() // no flash
    await page.waitForTimeout(8000)
    const cardB = page.locator('[data-testid="conductor-session"]', { hasText: b.title }).first()
    await expect(cardB.getByTestId('conductor-pill')).toHaveAttribute(
      'title',
      /Waiting for a build slot/,
      {
        timeout: 15_000
      }
    )
    await page.mouse.move(5, 5)
    await shots('2-meltdown-one-waiting')

    // 3. Two minutes: it runs anyway, and the card says so.
    await expect
      .poll(() => granted().includes('mb'), { timeout: 130_000, intervals: [2000] })
      .toBe(true)
    await cardB.hover()
    await expect(cardB.getByTestId('conductor-slot-late')).toBeVisible({ timeout: 15_000 })
    await shots('3-waited-2-min-running-anyway')
    release('ma')
    release('mb')

    // Settings → Advanced: the two switches' words.
    writeFileSync(loadFile, '4 18')
    await page.evaluate(() =>
      window.dispatchEvent(
        new CustomEvent('cove:open-settings', { detail: { section: 'advanced' } })
      )
    )
    const heavyRow = page.getByTestId('settings-heavy-slots')
    await expect(heavyRow).toBeVisible({ timeout: 15_000 })
    await heavyRow.scrollIntoViewIfNeeded()
    await shots('4-settings-advanced')
  } finally {
    await app.close()
  }
})
