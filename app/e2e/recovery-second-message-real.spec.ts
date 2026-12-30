import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * A message sent after a recovery pause, or while an old process will not stop, has its own line below it
 * (#759, 2026-12-30). COVE_PERF_DATA: a data_copy (cloned here); SECOND_SHOTS: a folder for pictures. A stand-in
 * Claude that always loses its connection, an empty home, no window on screen.
 */
const DATA = process.env.COVE_PERF_DATA
const SHOTS = process.env.SECOND_SHOTS
const PROJECT = process.env.SECOND_PROJECT ?? 'superagent'
const OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const FAKE = `#!${process.execPath}
const a = process.argv.slice(2)
if (a[0] === '--version') { console.log('2.1.358 (Claude Code)'); process.exit(0) }
if (a[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, email: 'test@example.com', subscriptionType: 'max' })); process.exit(0) }
if (!a.includes('stream-json')) process.exit(0)
const out = (x) => console.log(JSON.stringify({ session_id: a.includes('--resume') ? a[a.indexOf('--resume') + 1] : 's', parent_tool_use_id: null, ...x }))
out({ type: 'system', subtype: 'init', model: 'claude-opus-5-6', tools: [] })
let b = ''
process.stdin.on('data', (c) => { b += c; let n; while ((n = b.indexOf('\\n')) >= 0) { const m = JSON.parse(b.slice(0, n)); b = b.slice(n + 1)
  if (m.type === 'user') setTimeout(() => out({ type: 'result', is_error: true, result: 'API Error: Connection dropped (ECONNRESET).' }), 400) } })
`
// Stands in for a process that cannot be ended: its group always looks alive to the app.
const LINGERS = `const kill = process.kill.bind(process); process.kill = (pid, s) => (s === 0 && pid < 0) || kill(pid, s);\n`

test.skip(!DATA, 'needs COVE_PERF_DATA')
for (const kind of ['pause', 'block'] as const)
  test(`${kind}: the second message has its own line below it`, async () => {
    test.setTimeout(170_000)
    const tmp = mkdtempSync(join(tmpdir(), 'second-'))
    const [data, proj, home] = ['data', 'proj', 'home'].map((d) => join(tmp, d))
    for (const d of [data, proj, join(home, '.claude')]) mkdirSync(d, { recursive: true })
    writeFileSync(join(home, '.claude', 'settings.json'), '{}')
    writeFileSync(join(home, '.claude.json'), '{}')
    writeFileSync(join(tmp, 'claude'), FAKE)
    chmodSync(join(tmp, 'claude'), 0o755)
    for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
    execFileSync('/usr/bin/sqlite3', [join(data, 'cove.db'),
      `update chats set provider='claude', cwd=case when cwd is null then null else '${proj}' end; update workspaces set path='${proj}';
       update kv set value=coalesce((select nullif(spaceId,'') from workspaces where name='${PROJECT}'),'default') where key='space.active';`])
    const entry = join(OUT, 'main', `second-message-${kind}.cjs`)
    writeFileSync(entry, (kind === 'block' ? LINGERS : '') + readFileSync(join(__dirname, 'quiet-launch.cjs'), 'utf8'))
    const app = await electron.launch({
      args: ['--use-mock-keychain', '--password-store=basic', entry],
      env: { ...process.env, COVE_E2E_QUIET: '1', COVE_NO_GIT_FETCH: '1', COVE_USER_DATA: data, HOME: home, NODE_ENV: 'production',
        COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'), COVE_E2E_CODEX_BIN: '/usr/bin/false', COVE_E2E_AGY_BIN: '/usr/bin/false', COVE_E2E_OFFLINE_FILE: '/nonexistent-second' } as Record<string, string>
    })
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
      await page.evaluate(() => { for (const k of ['cove.onboarded', 'cove.connectionsOffered']) localStorage.setItem(k, '1'); localStorage.setItem('cove.sidebarCollapsed', '0') })
      await page.reload()
      await page.waitForSelector('.sidebar', { timeout: 60_000 })
      await page.getByTestId('sidebar-conductor-row').filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
      const input = page.locator('textarea.easy-input:visible').first()
      const say = async (t: string): Promise<void> => { await input.fill(t); await input.press('Enter') }
      const line = page.getByText(kind === 'pause' ? /Connection recovery paused/ : /previous agent process has not stopped/)
      await say('First request while the connection is dead')
      await expect(line.last()).toBeVisible({ timeout: 110_000 })
      const before = await line.count()
      const second = 'Hello again, are you there?'
      await say(second)
      await expect.poll(() => line.count(), { timeout: 30_000 }).toBeGreaterThan(before)
      await expect.poll(() => below(page, second, line)).toBe(true)
      await page.waitForTimeout(1500)
      await expect(page.getByText(/^Working \d/)).toHaveCount(0)
      await expect(page.getByText(/Waiting for the agent to read it/)).toHaveCount(0)
      if (SHOTS) {
        mkdirSync(SHOTS, { recursive: true })
        for (const theme of ['light', 'dark']) {
          await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
          await page.waitForTimeout(250)
          await page.screenshot({ path: join(SHOTS, `${kind}-second-${theme}.png`) })
        }
      }
    } finally {
      await app.close()
    }
  })

/** The newest line stands lower in the chat than the message (the list's order in the page is not its order on screen). */
async function below(page: Page, message: string, line: ReturnType<Page['getByText']>): Promise<boolean> {
  const chat = (await page.locator('textarea.easy-input:visible').first().boundingBox())!
  const lowest = async (l: ReturnType<Page['getByText']>): Promise<number> => {
    let y = -1
    for (const at of await l.all()) {
      const b = await at.boundingBox()
      if (b && b.x > chat.x - 100 && b.x < chat.x + chat.width + 100) y = Math.max(y, b.y)
    }
    return y
  }
  const [m, l] = [await lowest(page.getByText(message)), await lowest(line)]
  if (!(m >= 0 && l > m)) console.log('message at', m, 'line at', l)
  return m >= 0 && l > m
}
