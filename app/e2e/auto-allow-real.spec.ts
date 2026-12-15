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
 * Auto-allow (shared/auto-allow.ts) on a CLONE of the person's real stores (COVE_PERF_DATA): a
 * real Conductor with all its agents open. An agent asks to run "cat server.ini …" (the
 * 2026-12-15 screenshot); the strip shows it with "Auto-allow all"; one click answers it Allow,
 * the strip goes, the amber chip shows in the header and Main's chat gets the quiet line; the next
 * request is answered at once with no strip; a sign_in still asks; the chip's popover keeps it
 * on / turns it off, and off the strip asks again. AA_SHOTS=<dir> saves light and dark views.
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
process.stdin.on('data', () => setInterval(() => {}, 1000))
`

test.skip(!DATA, 'set COVE_PERF_DATA')

test('real data: Auto-allow answers the agents’ permission requests', async () => {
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
  const [a, b] = sql(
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
    await page.waitForSelector('.sidebar', { timeout: 90_000 })
    const mcp = readFileSync(join(fake, 'mcp-url.txt'), 'utf8')
    const both = async (n: string): Promise<void> => {
      if (!OUT) return
      for (const t of ['light', 'dark'] as const) {
        await page.evaluate((x) => document.documentElement.setAttribute('data-theme', x), t)
        await page.waitForTimeout(350)
        await page.screenshot({ path: join(OUT, `${n}-${t}.png`) })
      }
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
    }
    const ask = (chat: string, tool: string, input: Record<string, unknown>): Promise<string> =>
      fetch(`${mcp}?ws=${encodeURIComponent(wsId)}&chat=${encodeURIComponent(chat)}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream'
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'permission_prompt', arguments: { tool_name: tool, input } }
        })
      })
        .then((r) => r.text())
        .catch(() => '')
    const allowed = (s: string): boolean => s.includes('\\"behavior\\":\\"allow\\"')

    await page
      .getByTestId('sidebar-conductor-row')
      .filter({ has: page.locator('.sidebar-conductor-name', { hasText: PROJECT }) })
      .first()
      .locator('.sidebar-conductor-name')
      .click()
    await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, {
      timeout: 30_000
    })
    const strip = page.getByTestId('conductor-escalations')
    const chip = page.getByTestId('auto-allow-chip')
    await expect(chip).toHaveCount(0)

    // 1. The screenshot's request: the strip, with "Auto-allow all".
    const r1 = ask(a, 'Bash', { command: 'cat server.ini and grep -n payin src/*.ts' })
    await expect(strip).toBeVisible({ timeout: 15_000 })
    await expect(page.getByTestId('auto-allow-strip')).toBeVisible()
    await page.waitForTimeout(800)
    await both('1-strip')

    // 2. One click: answered Allow, strip gone, chip on, the quiet line in Main's chat.
    await page.getByTestId('auto-allow-strip').click()
    expect(allowed(await r1)).toBe(true)
    await expect(strip).toHaveCount(0)
    await expect(chip).toBeVisible()
    await expect(page.locator(`[data-chat-view="${main}"]`).first()).toContainText(
      'Auto-allowed',
      { timeout: 10_000 }
    )

    // 3. The next request: answered at once, no strip ever.
    const t0 = Date.now()
    expect(allowed(await ask(b, 'Bash', { command: 'npm test -- payin' }))).toBe(true)
    console.log('AUTO-ALLOW ms', Date.now() - t0)
    await page.waitForTimeout(600)
    await expect(strip).toHaveCount(0)
    await both('2-on')

    // 4. A hard floor still asks: a saved login.
    const floor = ask(b, 'mcp__cove-browser__sign_in', { login: 'x' })
    await expect(strip).toBeVisible({ timeout: 15_000 })
    await page.getByTestId('approval-strip-deny').click()
    expect(allowed(await floor)).toBe(false)

    // 5. The chip's popover: keep on, then turn off; off, the strip asks again.
    await chip.click()
    await expect(page.getByTestId('auto-allow-pop')).toBeVisible()
    await page.getByTestId('auto-allow-keep').check()
    await both('3-popover')
    expect(await page.evaluate((w) => window.cove.conductorAutoAllowGet(w), wsId)).toEqual({
      on: true,
      keep: true
    })
    await page.getByTestId('auto-allow-off').click()
    await expect(chip).toHaveCount(0)
    const r3 = ask(a, 'Bash', { command: 'ls' })
    await expect(strip).toBeVisible({ timeout: 15_000 })
    await page.getByTestId('approval-strip-approve').click()
    expect(allowed(await r3)).toBe(true)
    await both('4-off-asks-again')
  } finally {
    await app.close().catch(() => undefined)
    for (const d of [fake, home, data]) rmSync(d, { recursive: true, force: true })
  }
})
