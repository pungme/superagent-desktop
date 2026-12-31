import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * The Stop button on a real long Conductor with agents: an agent finishes after it, its notice has a turn of its own,
 * and the stop still stands when a silent request is made again. Stand-in agents on a data_copy, never the live files:
 * COVE_PERF_DATA=<copy> STOP_SHOTS=<dir> npx playwright test e2e/conductor-stop-real.spec.ts
 */
const SHOTS = process.env.STOP_SHOTS
const DATA = process.env.COVE_PERF_DATA ?? ''
const PROJECT = 'superagent'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.1.358 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (args[0] === 'mcp' || args[0] === 'update' || !args.includes('stream-json')) process.exit(0)
const r = args.indexOf('--resume')
const sid = r >= 0 ? args[r + 1] : 's-' + process.pid
const out = (o) => process.stdout.write(JSON.stringify({ session_id: sid, parent_tool_use_id: null, ...o }) + '\\n')
let n = 0
// A turn that runs: 'silent' (its request has no word) or 'step'. What comes meanwhile is unread.
let turn = null
let unread = []
const say = (text) => {
  out({ type: 'assistant', message: { id: 'a' + n++, role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'text', text }] } })
  out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', duration_api_ms: 900 + n })
}
const read = (text) => {
  fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(text) + '\\n')
  // The state block and Superagent's notices hold real words: only what the person wrote counts.
  text = text.slice(text.lastIndexOf('[End of Conductor state]') + 1)
  if (/Superagent\\]/.test(text) && !/that stands|AGENT JOB|why did you|film test$/.test(text)) return setTimeout(() => say('Noted. The film test stays stopped.'), 900)
  if (/AGENT JOB/.test(text)) {
    out({ type: 'assistant', message: { id: 'm' + n++, role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'tool_use', id: 'job', name: 'Bash', input: { command: 'npm test' } }] } })
    return setTimeout(() => { out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'job', content: 'ok' }] } }); say('The header no longer collapses. NEEDS YOU: shall I merge it?') }, 14000)
  }
  if (/that stands/.test(text)) return setTimeout(() => say('You are right, I stopped the film test. It stays stopped until you say otherwise.'), 900)
  if (/why did you/.test(text)) { out({ type: 'system', subtype: 'status', status: 'requesting' }); return void (turn = 'silent') }
  if (/They said stop/.test(text)) return setTimeout(() => say('Stopped. No agent is running, and nothing opens on your screen.'), 900)
  if (/without windows/.test(text)) return setTimeout(() => say('Every test now runs without windows. Sorry, I should have said so at once.'), 900)
  out({ type: 'system', subtype: 'status', status: 'requesting' })
  if (/timeline/.test(text)) return void (turn = 'silent')
  if (/film/.test(text)) {
    turn = 'step'
    return out({ type: 'assistant', message: { id: 'm' + n++, role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'tool_use', id: 'tu' + n, name: 'Bash', input: { command: 'npm run film-test' } }] } })
  }
  say('Noted.')
}
out({ type: 'system', subtype: 'init', model: 'claude-opus-5-6', tools: [], capabilities: process.env.FAKE_OLD ? [] : ['interrupt_cancel_queued_v1'] })
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const m = JSON.parse(buf.slice(0, nl)); buf = buf.slice(nl + 1)
    const answer = (response, ms = 0) => setTimeout(() => out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response } }), ms)
    if (m.type === 'control_request') {
      const q = m.request
      if (q.subtype === 'side_question') answer({ response: 'ORDER', synthetic: false }, 900)
      else if (q.subtype === 'background_tasks') answer({ backgrounded: false })
      else if (q.subtype === 'cancel_async_message') {
        const had = unread.some((x) => x.uuid === q.message_uuid)
        unread = unread.filter((x) => x.uuid !== q.message_uuid)
        answer({ cancelled: had })
      } else if (q.subtype === 'interrupt') {
        answer({})
        if (turn) out({ type: 'result', subtype: 'error_during_execution', is_error: true, duration_api_ms: 700 + n++ })
        turn = null
        unread = []
      } else answer({})
      continue
    }
    if (m.type !== 'user') continue
    const text = [].concat(m.message.content).map((p) => p.text || p).join('')
    if (turn) unread.push({ uuid: m.uuid, text })
    else read(text)
  }
})
`

async function shoot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  const skip = page.getByRole('button', { name: 'Skip', exact: true })
  if (await skip.isVisible().catch(() => false)) await skip.click()
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
    await page.waitForTimeout(250)
    await page.screenshot({ path: join(SHOTS, `${name}-${theme}.png`) })
  }
}

async function conductor(run: (c: { page: Page; say: (t: string) => Promise<void>; read: () => string[] }) => Promise<void>): Promise<void> {
  const tmp = mkdtempSync(join(tmpdir(), 'cove-answers-'))
  const [data, proj, home] = ['data', 'lantern', 'home'].map((d) => join(tmp, d))
  for (const d of [data, proj, join(home, '.claude')]) mkdirSync(d, { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  writeFileSync(join(proj, 'README.md'), '# e2e\n')
  writeFileSync(join(tmp, 'claude'), FAKE)
  chmodSync(join(tmp, 'claude'), 0o755)
  for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(DATA, f), join(data, f)])
  execFileSync('/usr/bin/sqlite3', [join(data, 'cove.db'), `update chats set provider='claude', cwd=case when cwd is null then null else '${proj}' end; update workspaces set path='${proj}'; update kv set value=coalesce((select nullif(spaceId,'') from workspaces where name='${PROJECT}'),'default') where key='space.active';`])
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_NO_GIT_FETCH: '1',
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'),
      COVE_E2E_CLAUDE_DECLARE: '1',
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
    await page.evaluate(async () => {
      for (const [k, v] of [['cove.onboarded', '1'], ['cove.sidebarCollapsed', '0'], ['cove.connectionsOffered', '1']]) localStorage.setItem(k, v)
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    await page.getByTestId('sidebar-conductor-row').filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const input = page.locator('textarea.easy-input:visible').first()
    await run({
      page,
      say: async (t) => {
        await input.fill(t)
        await input.press('Enter')
      },
      read: () => (existsSync(join(tmp, 'log')) ? readFileSync(join(tmp, 'log'), 'utf8') : '').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string)
    })
  } finally {
    await app.close()
  }
}
const msg = (page: Page, text: string | RegExp): ReturnType<Page['locator']> => page.locator('.easy-msg:visible', { hasText: text })

test('the stop stands after an agent\'s notice, on a long real chat', async () => {
  test.skip(!DATA, 'needs COVE_PERF_DATA')
  test.setTimeout(170_000)
  await conductor(async ({ page, say, read }) => {
    await page.waitForTimeout(3000)
    const agents = await page.evaluate(async (name) => {
      const main = (await window.cove.conductorOverview()).find((c) => c.name === name)!
      const open = main.agents ?? []
      await window.cove.conductorSend(open[0].chatId, 'AGENT JOB: stop the header collapsing')
      return { ticket: open[0].ticket, open: open.length }
    }, PROJECT)
    await say('Run the film test')
    await expect(page.locator('.easy-step-now:visible').first()).toContainText('npm run film-test', { timeout: 40_000 })
    await page.waitForTimeout(1500)
    await shoot(page, '1-working')
    await page.locator('.easy-stop:visible').first().click()
    await page.waitForTimeout(2500)
    await shoot(page, '2-stopped')
    const n = read().length
    // The agent ends its turn; Superagent tells the Conductor, which reads that in a turn of its own.
    const notice = (): string | undefined => read().slice(n).find((t) => /\[Superagent\] Finished: #\d+/.test(t.slice(t.lastIndexOf('[End of Conductor state]') + 1)))
    await expect.poll(() => !!notice(), { timeout: 45_000 }).toBe(true)
    await page.waitForTimeout(2500)
    await shoot(page, '3-notice')
    await expect(page.locator('.easy-stop:visible')).toHaveCount(0, { timeout: 30_000 })
    await say('why did you run it?')
    await expect.poll(() => read().some((t) => /why did you run it/.test(t)), { timeout: 20_000 }).toBe(true)
    await say('hello?')
    await expect(msg(page, 'It stays stopped until you say otherwise.')).toHaveCount(1, { timeout: 45_000 })
    await page.waitForTimeout(1500)
    await shoot(page, '4-stop-stands')
    // The other chats of the copy write to the same log: the re-ask is found by its words.
    const last = read().slice(n).find((t) => /hello\?/.test(t))!
    console.log(JSON.stringify({ agents: agents.open, notice: notice()!.slice(-400), last: last.slice(0, 700) }))
    expect(last).toMatch(/the person stopped your work, and that stands/)
    expect(read().slice(n).filter((t) => /Nobody stopped/.test(t))).toEqual([])
  })
})
