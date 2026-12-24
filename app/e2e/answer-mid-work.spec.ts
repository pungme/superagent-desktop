import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * "whatis omit (cut) again?" then "bro answer me" (2026-12-25): the answer came between two steps, as a
 * progress update, and was drawn as grey thinking. The stand-in says what Claude 2.1.358 said.
 * COVE_PERF_DATA (a data_copy): in a real Conductor (ANS_PROJECT); folders and HOME are stand-ins.
 * ANS_SHOTS=<dir>: light and dark. COVE_APP_OUT=<dir>: another build (ANS_OLD=1: one from before).
 */
const DATA = process.env.COVE_PERF_DATA
const SHOTS = process.env.ANS_SHOTS
const PROJECT = process.env.ANS_PROJECT ?? 'opencrew'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const ANSWER =
  "Omit takes a shot off the schedule and keeps it in the list, and Restore brings it back, while Optional means you'll shoot it only if there's time. I'm finishing the clearer Hide button next."

const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.1.358 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (args[0] === 'mcp' || args[0] === 'update' || !args.includes('stream-json')) process.exit(0)
const r = args.indexOf('--resume')
const sid = r >= 0 ? args[r + 1] : 's-' + process.pid
const out = (o) => process.stdout.write(JSON.stringify({ session_id: sid, parent_tool_use_id: null, ...o }) + '\\n')
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const status = (s) => out({ type: 'system', subtype: 'status', status: s })
const ev = (event) => out({ type: 'stream_event', event })
let n = 0
let asked = false
const step = async (command, ms) => {
  const id = 'tu' + process.pid + n++
  out({ type: 'assistant', message: { id: 'm' + id, role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } })
  await wait(ms)
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } })
  status('requesting')
}
const ANSWER = ${JSON.stringify(ANSWER)}
const job = async () => {
  status('requesting')
  await step('npm run seed', 4000)
  await wait(4000)
  ev({ type: 'message_start', message: { id: 'ans' } })
  ev({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } })
  for (const p of ANSWER.match(/.{1,40}/g)) ev({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: p } })
  ev({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '\\n\\n' } })
  out({ type: 'assistant', message: { id: 'ans', role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'thinking', thinking: ANSWER + '\\n\\n', signature: 's' }] }, narration_block_indexes: [0], thinking_display: 'updates' })
  ev({ type: 'content_block_stop', index: 0 })
  await step('npm test', 5000)
  status('compacting')
  while (!asked) await wait(100)
  await wait(6000)
  status(null)
  out({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto', pre_tokens: 369000, post_tokens: 18000 } })
  status('requesting')
  await wait(500)
  out({ type: 'assistant', message: { id: 'end', role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'text', text: 'The Hide button is clearer now.' }] } })
  out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', duration_api_ms: 900 })
}
out({ type: 'system', subtype: 'init', model: 'claude-opus-5-6', tools: [] })
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const m = JSON.parse(buf.slice(0, nl)); buf = buf.slice(nl + 1)
    if (m.type !== 'user') continue
    const text = [].concat(m.message.content).map((p) => p.text || p).join('')
    fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(text) + '\\n')
    if (text.endsWith('bro answer me')) asked = true
    if (text.endsWith('clearer Hide button')) void job()
  }
})
`

async function shoot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
    await page.waitForTimeout(250)
    await page.screenshot({ path: join(SHOTS, `${name}-${theme}.png`) })
  }
}

test('an answer between two steps is a message, and a message without one says where it stands', async () => {
  test.setTimeout(100_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-ans-'))
  const [data, proj, home] = ['data', 'proj', 'home'].map((d) => join(tmp, d))
  for (const d of [data, proj, join(home, '.claude')]) mkdirSync(d, { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  writeFileSync(join(proj, 'README.md'), '# e2e\n')
  writeFileSync(join(tmp, 'claude'), FAKE)
  chmodSync(join(tmp, 'claude'), 0o755)
  if (DATA) {
    for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(DATA, f), join(data, f)])
    execFileSync('/usr/bin/sqlite3', [
      join(data, 'cove.db'),
      `update chats set provider='claude', cwd=case when cwd is null then null else '${proj}' end;
       update workspaces set path='${proj}';
       update kv set value=coalesce((select nullif(spaceId,'') from workspaces where name='${PROJECT}'),'default') where key='space.active';`
    ])
  }
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_NO_GIT_FETCH: '1',
      COVE_USER_DATA: data,
      ...(DATA ? {} : { COVE_E2E_PROJECT: proj }),
      COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'),
      COVE_E2E_CODEX_BIN: '/usr/bin/false',
      COVE_E2E_AGY_BIN: '/usr/bin/false',
      FAKE_LOG: join(tmp, 'log'),
      HOME: home,
      NODE_ENV: 'production'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.evaluate(async (seed) => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
      localStorage.setItem('cove.connectionsOffered', '1')
      if (seed) await window.cove.conductorEnable((await window.cove.storeTree()).flatMap((g) => g.workspaces).find((w) => w.path.endsWith('/proj'))!.id, [])
    }, !DATA)
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const row = page.getByTestId('sidebar-conductor-row')
    await (DATA ? row.filter({ hasText: PROJECT }) : row).first().locator('.sidebar-conductor-name').click()
    const input = page.locator('textarea.easy-input:visible').first()
    const say = async (text: string): Promise<void> => {
      await input.fill(text)
      await input.press('Enter')
    }
    const line = page.locator('[data-testid="sent-line"]:visible')
    await say('Make a clearer Hide button')
    await expect(page.locator('.easy-step-now:visible, .easy-thinking:visible').first()).toBeVisible({ timeout: 30_000 })
    await page.waitForTimeout(1500)
    await expect(line).toHaveCount(0)
    await say('whatis omit (cut) again?')
    if (!process.env.ANS_OLD) {
      // Its step first, then read: never "read" before a request began after it.
      await expect(page.locator('.easy-step-waiting:visible')).toContainText('waits for this step')
      await expect(line).toContainText('Your message was read. No answer yet', { timeout: 10_000 })
      // Said where the person looks, not below the edge of the chat.
      await expect
        .poll(() => line.evaluate((el) => el.getBoundingClientRect().bottom <= el.closest('.easy-scroll')!.getBoundingClientRect().bottom + 1))
        .toBe(true)
      await shoot(page, 'read')
    }
    await expect(page.getByText('Omit takes a shot off the schedule').first()).toBeVisible({ timeout: 15_000 })
    await shoot(page, 'answered')
    await expect(page.locator('.easy-msg:visible', { hasText: 'Omit takes a shot off the schedule' })).toHaveCount(1)
    await expect(page.locator('.easy-thought:visible', { hasText: 'Omit takes' })).toHaveCount(0)
    await expect(line).toHaveCount(0)
    // Sent while the CLI makes room: said as that, not as read.
    await page.waitForTimeout(6000)
    await say('bro answer me')
    await expect(line).toContainText('Making room in this long conversation first', { timeout: 10_000 })
    await shoot(page, 'making-room')
    await expect(page.locator('.easy-msg:visible', { hasText: 'The Hide button is clearer now.' })).toHaveCount(1, { timeout: 15_000 })
    await expect(line).toHaveCount(0)
    const sent = readFileSync(join(tmp, 'log'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string)
    expect(sent.find((t) => t.includes('whatis omit'))).toMatch(/Reply to it FIRST/)
  } finally {
    await app.close()
  }
})
