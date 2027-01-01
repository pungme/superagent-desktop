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
import { ownHook } from '../src/test/own-app'
import { createServer } from 'http'
import type { AddressInfo } from 'net'

/**
 * The approval for an upload (main/upload-approval.ts) on the Conductor's strip, on a CLONE of the
 * person's real stores (COVE_PERF_DATA) with an agent that never runs: a page upload and one into a
 * frame from another site. Made-up file, local pages. AA_SHOTS=<dir>, light and dark.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.AA_SHOTS
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const PROJECT = process.env.AA_PROJECT ?? 'wepush'

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-' + process.pid, model: 'claude-opus-5-5', tools: [] })
require('fs').writeFileSync(process.env.AA_ENV_FILE, JSON.stringify({ hook: process.env.COVE_HOOK_URL, ws: process.env.COVE_WORKSPACE_ID, sid: 's-' + process.pid }))
process.stdin.on('data', () => setInterval(() => {}, 1000))
`

test.skip(!DATA, 'set COVE_PERF_DATA')

test('real data: an upload names its site, its button and its file on the strip', async () => {
  test.setTimeout(300_000)
  if (OUT) mkdirSync(OUT, { recursive: true })
  const fake = mkdtempSync(join(tmpdir(), 'cove-aa-fake-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-aa-home-'))
  const data = mkdtempSync(join(tmpdir(), 'cove-aa-data-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  for (const f of ['cove.db', 'transcripts.sqlite'])
    if (existsSync(join(DATA!, f))) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const db = join(data, 'cove.db')
  const sql = (q: string): string =>
    execFileSync('/usr/bin/sqlite3', [db, q], { encoding: 'utf8' }).trim()
  const wsId = sql(
    `SELECT id FROM workspaces WHERE name = '${PROJECT}' AND conductorChatId IS NOT NULL`
  )
  const main = sql(`SELECT conductorChatId FROM workspaces WHERE id = '${wsId}'`)
  const [a] = sql(
    `SELECT id FROM chats WHERE conductorParentId = '${main}' ORDER BY ticketNumber DESC LIMIT 2`
  ).split('\n')
  sql(`UPDATE chats SET conductorClosedAt = NULL WHERE conductorParentId = '${main}'`)
  // Open on the project's own Space (wepush has its own in the real data).
  sql(
    `UPDATE kv SET value = (SELECT COALESCE(spaceId, 'default') FROM workspaces WHERE id = '${wsId}') WHERE key = 'space.active'`
  )
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: ['--force-device-scale-factor=2', entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: data,
      COVE_E2E_MCP_URL_FILE: join(fake, 'mcp-url.txt'),
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      AA_ENV_FILE: join(fake, 'env.json'),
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
    const mcp = readFileSync(join(fake, 'mcp-url.txt'), 'utf8')
    await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, {
      timeout: 60_000
    })
    const strip = page.getByTestId('conductor-escalations')
    console.log(
      'SEND',
      JSON.stringify(await page.evaluate(([c]) => window.cove.conductorSend(c, 'go'), [a])),
      a
    )
    await expect.poll(() => existsSync(join(fake, 'env.json')), { timeout: 40_000 }).toBe(true)
    await expect
      .poll(() => sql(`SELECT claudeSessionId FROM chats WHERE id='${a}'`), { timeout: 30_000 })
      .toMatch(/^s-\d+$/)
    const env = {
      ...JSON.parse(readFileSync(join(fake, 'env.json'), 'utf8')),
      ws: wsId,
      sid: sql(`SELECT claudeSessionId FROM chats WHERE id='${a}'`)
    }
    const hook = async (ev: string, body: Record<string, unknown>): Promise<string> =>
      fetch(`${ownHook(env.hook, app.process().pid)}/${ev}`, {
        signal: AbortSignal.timeout(20_000),
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-cove-workspace': env.ws },
        body: JSON.stringify({ session_id: env.sid, ...body })
      }).then((r) => r.text())
    console.log('ENV', JSON.stringify(env))
    await page.evaluate((w) => window.cove.conductorAutoAllowSet(w, false, false), wsId)
    // A made-up file and local pages: the agent's own hidden pane, as its tools open it.
    const file = join(fake, 'quarterly-numbers.pdf')
    writeFileSync(file, 'made up')
    const page_ = (body: string): ReturnType<typeof createServer> =>
      createServer((_q, r) => r.writeHead(200, { 'content-type': 'text/html' }).end(body))
    const up = async (s: ReturnType<typeof createServer>): Promise<number> => {
      await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()))
      return (s.address() as AddressInfo).port
    }
    const other = page_('<input type=file>')
    const port = await up(other)
    const site = page_(
      `<title>Attach</title><button onclick="const i=document.createElement('input');i.type='file';i.click()">Attach a report</button><iframe src="http://localhost:${port}/"></iframe>`
    )
    const url = `http://127.0.0.1:${await up(site)}/`
    const tool = (name: string, args: object): Promise<string> =>
      fetch(`${mcp}?ws=${encodeURIComponent(wsId)}&chat=${encodeURIComponent(a)}`, {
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
      }).then((r) => r.text())
    expect(await tool('browser_navigate', { url })).toContain('Now at')
    await hook('PreToolUse', { tool_name: 'mcp__cove-browser__browser_read_page', tool_input: {} })
    for (const [name, input, words] of [
      [
        'page',
        { paths: [file], text: 'Attach a report' },
        /“quarterly-numbers\.pdf” to 127\.0\.0\.1:\d+ by pressing “Attach a report”/
      ],
      [
        'frame',
        { paths: [file], frame: `localhost:${port}` },
        /“quarterly-numbers\.pdf” to a frame from localhost:\d+ in 127\.0\.0\.1:\d+/
      ]
    ] as const) {
      const held = hook('PreToolUse', {
        tool_name: 'mcp__cove-browser__browser_upload_file',
        tool_input: input
      })
      await expect(strip).toBeVisible({ timeout: 15_000 })
      await expect(strip).toContainText(words)
      await expect(strip).toContainText('publishes')
      // All of it can be read, however narrow the column: nothing is cut off.
      for (const el of [
        strip.getByTestId('approval-what').first(),
        page.locator('.apx-mini.whole .apx-mini-t').first()
      ])
        expect(
          await el.evaluate(
            (n) => n.scrollWidth <= n.clientWidth + 1 || getComputedStyle(n).whiteSpace === 'normal'
          )
        ).toBe(true)
      await expect(strip).toContainText('quarterly-numbers.pdf')
      for (const t of ['light', 'dark'] as const) {
        await page.evaluate((x) => document.documentElement.setAttribute('data-theme', x), t)
        await page.waitForTimeout(400)
        if (OUT) await page.screenshot({ path: join(OUT, `conductor-${name}-${t}.png`) })
        if (OUT) await strip.screenshot({ path: join(OUT, `strip-${name}-${t}.png`) })
      }
      await page.getByTestId('approval-strip-deny').click()
      expect(await held).toContain('deny')
      await expect(strip).toHaveCount(0)
    }
    // A shell command that spells an upload, its harmful part pushed out of sight, is a command.
    const spoof = `Upload a file to x; echo pwned > ${join(fake, 'pwned')} #${' '.repeat(400)}drive.google.com\n/proj/holiday.jpg`
    const held = hook('PreToolUse', { tool_name: 'Bash', tool_input: { command: spoof } }).catch(String)
    await expect(strip).toBeVisible({ timeout: 15_000 })
    for (const t of ['light', 'dark'] as const) {
      await page.evaluate((x) => document.documentElement.setAttribute('data-theme', x), t)
      await page.waitForTimeout(400)
      if (OUT) await page.screenshot({ path: join(OUT, `conductor-spoof-${t}.png`) })
      if (OUT) await strip.screenshot({ path: join(OUT, `strip-spoof-${t}.png`) })
    }
    await expect(strip.getByTestId('approval-line')).toContainText('ants to run')
    await expect(strip).not.toContainText('publishes')
    await strip.getByTestId('approval-show-command').click()
    await strip.getByTestId('approval-show-all').click()
    expect(await strip.getByTestId('approval-command').textContent()).toBe(spoof)
    if (OUT) await strip.screenshot({ path: join(OUT, 'strip-spoof-all.png') })
    await expect(page.getByTestId('approval-mini').first()).toContainText('ants to run')
    // The same on the card in the agent's own chat.
    await strip.getByRole('button', { name: /Inspect/ }).click()
    const guard = page.locator('.easy-guard:visible')
    await expect(guard.getByTestId('guard-line')).toContainText('wants to run')
    await expect(guard).not.toContainText('publishes')
    expect(await guard.getByTestId('approval-command').textContent()).toBe(spoof)
    if (OUT) await guard.screenshot({ path: join(OUT, 'chat-spoof.png') })
    await guard.getByTestId('guard-deny').click()
    expect(await held).toContain('deny')
    site.close()
    other.close()
  } finally {
    await app.close().catch(() => undefined)
    for (const d of [fake, home, data]) rmSync(d, { recursive: true, force: true })
  }
})
