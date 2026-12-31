import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NO_KEYCHAIN, NO_REOPEN } from './stand-in'

/**
 * Incognito chats beside the person's real ones: an incognito chat is used and deleted, a second one is open
 * when the app is killed, and the next start cleans up. Every ordinary row must still be there, byte for byte.
 * COVE_PERF_DATA: a data_copy folder, cloned here. INCOGNITO_SHOTS: a folder for the pictures of the notice.
 * claude is a stand-in, HOME and every project folder are scratch ones.
 */
const DATA = process.env.COVE_PERF_DATA
const SHOTS = process.env.INCOGNITO_SHOTS
test.skip(!DATA, 'needs COVE_PERF_DATA')

/** New in every run: the real data may hold any word that was ever talked about. */
const WORD = 'Zq' + Array.from({ length: 12 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join('')

const CLAUDE = `#!${process.execPath}
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (!args.includes('stream-json')) process.exit(0)
const out = (o) => process.stdout.write(JSON.stringify({ session_id: 'e2e0e2e0-0000-4000-8000-' + String(process.pid).padStart(12, '0'), ...o }) + '\\n')
out({ type: 'system', subtype: 'init', model: 'claude-opus-5-5', tools: [] })
require('readline').createInterface({ input: process.stdin }).on('line', (l) => {
  let m; try { m = JSON.parse(l) } catch { return }
  if (m.type !== 'user') return
  const text = '${WORD}: ' + 'a long answer with \`code\` and words. '.repeat(400)
  out({ type: 'assistant', message: { id: 'a' + Date.now(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text }] } })
  out({ type: 'result', subtype: 'success', is_error: false, result: 'ok' })
})
`
/** What an ordinary chat has, one row each, as text to compare. */
const ROWS: [db: string, what: string, query: string][] = [
  ['cove.db', 'chats', "SELECT id, workspaceId, title, claudeSessionId, provider, model, pinned, archivedAt FROM %.chats WHERE COALESCE(incognito,0)=0"],
  ['cove.db', 'chat_data', 'SELECT id, data FROM %.chat_data'],
  ['cove.db', 'chat_events', 'SELECT * FROM %.chat_events'],
  ['cove.db', 'drafts', 'SELECT chatId, text FROM %.drafts'],
  // Addresses only: an ordinary page that loads with the internet blocked gets the title "Couldn't load …".
  ['cove.db', 'history', 'SELECT url FROM %.history'],
  ['cove.db', 'kv keys', 'SELECT key FROM %.kv'],
  ['cove.db', 'workspaces', 'SELECT id, name FROM %.workspaces'],
  ['cove.db', 'todos', 'SELECT id, title FROM %.cards'],
  ['transcripts.sqlite', 'messages', 'SELECT chatId, position, data FROM %.transcript_items'],
  ['transcripts.sqlite', 'transcripts', 'SELECT id FROM %.transcripts']
]

test('an incognito chat takes nothing of the ordinary ones with it, on real data', async () => {
  test.setTimeout(400_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-incog-real-'))
  const [data, proj, home, was] = ['data', 'proj', 'home', 'was'].map((d) => join(tmp, d))
  for (const d of [data, proj, was, join(home, '.claude')]) mkdirSync(d, { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  writeFileSync(join(tmp, 'claude'), CLAUDE)
  chmodSync(join(tmp, 'claude'), 0o755)
  const clone = (from: string, to: string): void => {
    for (const f of ['cove.db', 'transcripts.sqlite'])
      for (const end of ['', '-wal']) if (existsSync(join(from, f + end))) execFileSync('cp', ['-c', join(from, f + end), join(to, f + end)])
  }
  clone(DATA!, data)
  const sql = (path: string, q: string): string => execFileSync('/usr/bin/sqlite3', [path, q], { maxBuffer: 1 << 28 }).toString().trim()
  sql(
    join(data, 'cove.db'),
    `update chats set provider='claude', cwd=case when cwd is null then null else '${proj}' end;
     update workspaces set path='${proj}';
     -- A new chat starts on the agent used last, which may be one without a stand-in here.
     delete from kv where key in ('cove.provider', 'cove.model');
     update chats set keepUntilDone = 0; delete from kv where key = 'restartResume.running' or key like 'conductor.wait:%' or key = 'sim.line';
     delete from conductor_watches; delete from routines; delete from queued_sends;`
  )
  const entry = join(process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out'), 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  let app!: ElectronApplication
  let page!: Page
  const launch = async (): Promise<void> => {
    app = await electron.launch({
      // The real data has real pages in its saved tabs: none of them may be opened from here.
      args: [...NO_KEYCHAIN, '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1', entry, ...NO_REOPEN],
      env: {
        ...process.env,
        COVE_E2E_QUIET: '1',
        COVE_NO_GIT_FETCH: '1',
        COVE_USER_DATA: data,
        COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'),
        COVE_E2E_CODEX_BIN: '/usr/bin/false',
        COVE_E2E_AGY_BIN: '/usr/bin/false',
        HOME: home,
        TMPDIR: tmp,
        NODE_ENV: 'production'
      }
    })
    page = await app.firstWindow()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const outside = await app.evaluate(({ net }) => net.fetch('https://example.com').then(() => 'reached', () => 'blocked'))
    expect(outside, 'no page of the real data may load').toBe('blocked')
  }
  const start = async (): Promise<void> => {
    await page.getByTestId('new-incognito-chat').click()
    await expect(page.getByTestId('incognito-notice')).toBeVisible({ timeout: 20_000 })
    const box = page.locator('.easy-input textarea:visible, textarea:visible').first()
    await box.fill(`Tell me about ${WORD}`)
    await box.press('Enter')
    await expect(page.locator('.easy-scroll:visible').getByText(`${WORD}: a long`).first()).toBeVisible({ timeout: 40_000 })
    await page.waitForTimeout(1500)
  }
  try {
    // What the app itself tidies at a start is not this test's: compared from here on.
    await launch()
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await page.waitForTimeout(6000)
    await app.close()
    clone(data, was)

    await launch()
    await start()
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true })
      await page.locator('.easy-scroll:visible').evaluate((el) => {
        el.dispatchEvent(new WheelEvent('wheel', { deltaY: -9999, bubbles: true }))
        el.scrollTop = 0
      })
      for (const theme of ['light', 'dark'] as const) {
        await page.evaluate((t) => {
          localStorage.setItem('cove.theme', t)
          document.documentElement.dataset.theme = t
          window.cove.setTheme?.(t)
        }, theme)
        await page.waitForTimeout(700)
        await page.screenshot({ path: join(SHOTS, `real-${theme}.png`) })
        await page.getByTestId('incognito-notice').screenshot({ path: join(SHOTS, `notice-${theme}.png`) })
      }
    }
    const t0 = Date.now()
    await page.getByTestId('incognito-notice').getByRole('button', { name: 'Delete now' }).click()
    await expect(page.locator('.sidebar-chat-row.incognito')).toHaveCount(0)
    console.log(`deleted and gone from the sidebar in ${Date.now() - t0} ms`)
    await start()
    const gone = new Promise((r) => app.process().once('exit', r))
    app.process().kill('SIGKILL')
    await gone
    await launch()
    await expect(page.locator('.sidebar-chat-row.incognito')).toHaveCount(0)
    await page.waitForTimeout(4000)
    await app.close()

    for (const [db, what, q] of ROWS) {
      const [a, b] = [join(was, db), join(data, db)]
      const from = (s: string): string => q.replace('%', s)
      const [had, lost] = sql(
        a,
        `ATTACH '${b}' AS now; SELECT COUNT(*) FROM (${from('main')}); SELECT COUNT(*) FROM (${from('main')} EXCEPT ${from('now')});`
      ).split('\n')
      console.log(`${what}: ${had} before, ${lost} changed or missing after`)
      expect.soft(Number(had), `${what} were there`).toBeGreaterThan(0)
      if (Number(lost)) {
        const rows = (first: string, x: string, y: string): string =>
          sql(first, `ATTACH '${first === a ? b : a}' AS now; SELECT * FROM (${from(x)} EXCEPT ${from(y)}) LIMIT 5;`)
        console.log(`${what} before:\n${rows(a, 'main', 'now').slice(0, 900)}\n${what} after:\n${rows(b, 'main', 'now').slice(0, 900)}`)
      }
      expect.soft(Number(lost), what).toBe(0)
    }
    expect.soft(sql(join(data, 'cove.db'), 'SELECT COUNT(*) FROM chats WHERE incognito = 1')).toBe('0')
    for (const f of ['cove.db', 'transcripts.sqlite']) {
      const n = (d: string): number => Number(execFileSync('sh', ['-c', `cat "${join(d, f)}"* | grep -a -o -i ${WORD} | wc -l`]).toString())
      expect.soft(n(data), `${f}: the incognito chat's word`).toBe(0)
    }
  } finally {
    await app?.close().catch(() => undefined)
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
  }
})
