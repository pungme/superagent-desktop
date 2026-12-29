import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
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

/** Said to itself, with nothing asked: small and grey, as it always was. */
const CHATTER =
  'The tests pass with the new label. The old icon is still used in the shot list and in the print view, so I look at both of those next, and only then at the spacing around the button on a narrow window.'

const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.1.358 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
// A one-shot on the saved conversation, while the live one makes room.
if (process.env.FAKE_SIDE && args.includes('text')) { if (fs.readFileSync(0, 'utf8').includes('cloudflare')) setTimeout(() => { console.log('ANSWER\\nNo, from the saved chat.'); process.exit(0) }, 2500); else process.exit(0); return }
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
const CHATTER = ${JSON.stringify(CHATTER)}
const narrate = (id, words) => {
  ev({ type: 'message_start', message: { id } })
  ev({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } })
  for (const p of words.match(/.{1,40}/g)) ev({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: p } })
  ev({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '\\n\\n' } })
  out({ type: 'assistant', message: { id, role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'thinking', thinking: words + '\\n\\n', signature: 's' }] }, narration_block_indexes: [0], thinking_display: 'updates' })
  ev({ type: 'content_block_stop', index: 0 })
}
const job = async () => {
  status('requesting')
  await step('npm run seed', 4000)
  await wait(4000)
  narrate('ans', ANSWER)
  await step('npm test', 5000)
  narrate('chat', CHATTER)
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
const call = (id, name, input) => out({ type: 'assistant', message: { id: 'm-calls', role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'tool_use', id, name, input }] } })
const back = (id, content) => out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] } })
const long = () => call('long', 'Bash', { command: 'npm run build' })
// Unread while a step runs: it can be taken back.
let unread = null
const take = (texts) => { for (const t of texts) if (t.endsWith('cloudflare account?') || t.endsWith('closed agents')) out({ type: 'assistant', message: { id: 'r' + n++, role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'text', text: t.includes('already showed them') && !t.includes('NOT done') ? '[quiet]' : 'From the turn itself.' }] } }) }
const longStep = async () => { unread = []; status('requesting'); await step('swift test', 12000); const u = unread; unread = null; take(u.map((m) => m.text)); out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', duration_api_ms: 990 }) }
// In one breath, as 2.1.358 says it.
const full = async () => { unread = []; status('requesting'); status('compacting'); await wait(12000); status(null); out({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto', pre_tokens: 401000, post_tokens: 71000 } }); status('requesting'); const u = unread; unread = null; take(u.map((m) => m.text)); out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', duration_api_ms: 991 }) }
let room = null
const reply = (t, tokens = 180000) => { out({ type: 'assistant', message: { id: 'say' + n++, role: 'assistant', model: 'claude-opus-5-6', usage: { input_tokens: 5, cache_read_input_tokens: tokens }, content: [{ type: 'text', text: 'Reply to ' + t.split(' ').at(-1) }] } }); out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', duration_api_ms: 992 }) }
// What an own /compact can do instead: fail in its two ways, or begin a moment after it was sent.
const compact = () => {
  const how = process.env.FAKE_TIDY
  if (how === 'late') { unread = []; return setTimeout(compactNow, 1500) }
  if (!how) { unread = []; return compactNow() }
  status('compacting')
  setTimeout(() => { status(null); out(how === 'text' ? { type: 'result', subtype: 'success', is_error: false, result: 'Not compacted', duration_api_ms: 1 } : { type: 'result', subtype: 'error_during_execution', is_error: true, result: 'Failed to generate conversation summary. Your conversation is unchanged.', duration_api_ms: 1 }) }, 1000)
}
const compactNow = () => { status('compacting'); room = setTimeout(() => { room = null; status(null); out({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'manual', pre_tokens: 180000, post_tokens: 30000 } }); out({ type: 'result', subtype: 'success', is_error: false, result: '', duration_api_ms: 993 }); const u = unread; unread = null; for (const m of u) reply(m.text, 30000) }, 60000) }
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const m = JSON.parse(buf.slice(0, nl)); buf = buf.slice(nl + 1)
    if (m.type === 'control_request' && m.request.subtype === 'initialize')
      out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } })
    // It never moves, as while it waits for a build slot; said after FAKE_MOVE_MS.
    if (m.type === 'control_request' && m.request.subtype === 'background_tasks') {
      fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify('MOVE ' + m.request.tool_use_id) + '\\n')
      setTimeout(() => out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { backgrounded: false } } }), Number(process.env.FAKE_MOVE_MS || 0))
    }
    if (process.env.FAKE_SIDE && m.type === 'control_request' && m.request.subtype === 'side_question') {
      const q = m.request.question.split("The person's message:")[1]
      const response = q.includes('cloudflare') ? 'ANSWER\\nNo Cloudflare account is needed.' : 'ORDER\\nDone, I deleted them.'
      setTimeout(() => out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { response, synthetic: false } } }), 700)
    }
    if (m.type === 'control_request' && m.request.subtype === 'cancel_async_message') {
      const cancelled = !!unread && unread.some((x) => x.uuid === m.request.message_uuid)
      if (cancelled) unread = unread.filter((x) => x.uuid !== m.request.message_uuid)
      out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { cancelled } } })
    }
    // Its own words for an interrupted /compact; the conversation stays as it was.
    if (m.type === 'control_request' && m.request.subtype === 'interrupt' && room) { clearTimeout(room); room = null; fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify('CANCELED') + '\\n'); status(null); out({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'Compaction canceled.' }); for (const t of (unread || []).splice(0)) reply(t.text); unread = null }
    if (m.type !== 'user') continue
    const text = [].concat(m.message.content).map((p) => p.text || p).join('')
    fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(text) + '\\n')
    if (unread) { unread.push({ uuid: m.uuid, text }); continue }
    if (text === '/compact') { compact(); continue }
    if (/ LONG \\w+$/.test(text)) reply(text)
    if (text.endsWith('TEST it')) void longStep()
    if (text.endsWith('FULL up')) void full()
    if (text.endsWith('bro answer me')) asked = true
    if (text.endsWith('clearer Hide button')) void job()
    if (text.endsWith('BUILD it')) long()
    if (text.endsWith('COMPACT now')) status('compacting')
    if (text.endsWith('SEED it')) { status('requesting'); void step('npm run seed', 7000) }
    // An order that answers after 36 s, and a build made in the same message: it starts only then.
    if (text.endsWith('ORDER, then build')) {
      call('order', 'mcp__cove-browser__conductor_send_to_session', { ticket: 149, text: 'Keep only the iOS part going.' })
      long()
      setTimeout(() => back('order', 'Sent to #149. [agent:c-149]'), 36000)
    }
    if (r >= 0 && text.includes('the date')) {
      out({ type: 'assistant', message: { id: 'date', role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'text', text: 'It is Wednesday.' }] } })
      out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', duration_api_ms: 950 })
    }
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

type Ctx = { page: Page; app: ElectronApplication; say: (text: string, key?: string) => Promise<void>; sent: () => string[]; phoneLog: () => string[] }
async function conductor(env: Record<string, string>, run: (c: Ctx) => Promise<void>): Promise<void> {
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
      ...env,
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
    const say = async (text: string, key = 'Enter'): Promise<void> => {
      await input.fill(text)
      await input.press(key)
    }
    await run({ page, app, say, sent: () => (existsSync(join(tmp, 'log')) ? readFileSync(join(tmp, 'log'), 'utf8') : '').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string),
      // What every phone reads of this chat, in order.
      phoneLog: () => execFileSync('/usr/bin/sqlite3', ['-readonly', join(data, 'cove.db'), "select json_extract(data,'$.text') from chat_events where kind in ('user','assistant','notice') order by seq"], { encoding: 'utf8', maxBuffer: 1 << 30 }).split('\n').filter(Boolean)
    })
  } finally {
    await app.close()
  }
}

test('an answer between two steps is a message, and a message without one says where it stands', async () => {
  test.setTimeout(120_000)
  await conductor({}, async ({ page, say, sent }) => {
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
    // What it says to itself after that is not a message.
    await expect(page.locator('.easy-thought:visible', { hasText: 'The tests pass' })).toHaveCount(1, { timeout: 15_000 })
    await expect(page.locator('.easy-msg:visible', { hasText: 'The tests pass' })).toHaveCount(0)
    await shoot(page, 'narration')
    // Sent while the CLI makes room: said as that, not as read.
    await page.waitForTimeout(500)
    await say('bro answer me')
    await expect(line).toContainText('Tidying up its memory, your message is next', { timeout: 10_000 })
    await shoot(page, 'waits-for-room')
    // Whole, with its time, in the Conductor's normal column.
    expect(await line.locator('span').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await expect(line).toHaveText(/ · \d+s$/)
    await shoot(page, 'making-room')
    await expect(page.locator('.easy-msg:visible', { hasText: 'The Hide button is clearer now.' })).toHaveCount(1, { timeout: 15_000 })
    await expect(line).toHaveCount(0)
    expect(sent().find((t) => t.includes('whatis omit'))).toMatch(/Reply to it FIRST/)
    // The same from the saved chat.
    await page.waitForTimeout(1500)
    await page.reload()
    await expect(page.locator('.easy-msg:visible', { hasText: 'Omit takes a shot off the schedule' })).toHaveCount(1, { timeout: 30_000 })
    await expect(page.locator('.easy-msg:visible', { hasText: 'The tests pass' })).toHaveCount(0)
  })
})

const paused = (page: Page): ReturnType<Page['locator']> =>
  page.locator('[data-testid="system-notice"]:visible').filter({ hasText: 'Paused what it was doing to answer you.' })
const answered = (page: Page): ReturnType<Page['locator']> => page.locator('.easy-msg:visible', { hasText: 'It is Wednesday.' })

// Review 1, major 1: the 8 s move and the 30 s cut came due in one pass, and the cut counted as done without running.
test('a step that starts after 30 s of waiting and cannot move is still cut', async () => {
  test.setTimeout(120_000)
  await conductor({}, async ({ page, say, sent }) => {
    await say('ORDER, then build')
    await expect(page.locator('.easy-step-now:visible').first()).toBeVisible({ timeout: 30_000 })
    await say('and the date?')
    await expect(paused(page)).toHaveCount(1, { timeout: 60_000 })
    await expect(answered(page)).toHaveCount(1, { timeout: 15_000 })
    // It was asked to move before it was ended.
    expect(sent()).toContain('MOVE long')
  })
})

for (const how of ['button', 'cmd-enter'] as const)
  test(`asked for an answer now while the step is asked to move: it still gives one (${how})`, async () => {
    test.setTimeout(100_000)
    await conductor({ FAKE_MOVE_MS: '2500' }, async ({ page, say, sent }) => {
      await say('BUILD it')
      await expect(page.locator('.easy-step-now:visible').first()).toContainText('npm run build', { timeout: 30_000 })
      await say('and the date?')
      await expect.poll(() => sent().filter((t) => t.startsWith('MOVE')).length, { timeout: 15_000 }).toBe(1)
      const at = Date.now()
      if (how === 'button') await page.getByRole('button', { name: 'Answer now' }).click()
      else await say('the date, please', 'Meta+Enter')
      await expect(paused(page)).toHaveCount(1, { timeout: 14_000 })
      await expect(answered(page)).toHaveCount(1, { timeout: 15_000 })
      console.log(how, 'answered after', Date.now() - at, 'ms')
    })
  })

test('stopped while it makes room: the next message does not say it still does', async () => {
  test.setTimeout(120_000)
  await conductor({}, async ({ page, say }) => {
    const line = page.locator('[data-testid="sent-line"]:visible')
    await say('COMPACT now')
    await expect(line).toContainText('Tidying up its memory', { timeout: 30_000 })
    await page.locator('textarea.easy-input:visible').first().press('Meta+.')
    await expect(page.locator('[data-testid="system-notice"]:visible').filter({ hasText: 'Stopped.' })).toHaveCount(1, { timeout: 15_000 })
    await say('BUILD it')
    await expect(page.locator('.easy-step-now:visible').first()).toContainText('npm run build', { timeout: 30_000 })
    await expect(line).toHaveCount(0)
  })
})

/** Main's id of the running agent, in `agentUp` of the main process. */
const noteAgent = (app: ElectronApplication): Promise<void> =>
  app.evaluate(({ BrowserWindow }) => {
    const wc = BrowserWindow.getAllWindows()[0].webContents
    const send = wc.send.bind(wc)
    wc.send = (ch: string, ...rest: unknown[]): void => {
      if (ch.startsWith('agent:event:')) (globalThis as { agentUp?: string }).agentUp = ch.slice('agent:event:'.length)
      send(ch, ...rest)
    }
  })

test('a message sent from the phone mid-work says when it was read', async () => {
  test.setTimeout(120_000)
  await conductor({}, async ({ page, app, say }) => {
    // As main tells the window (agent.ts `announceSend`); the phone itself is not part of this.
    await noteAgent(app)
    await say('SEED it')
    await expect(page.locator('.easy-step-now:visible').first()).toContainText('npm run seed', { timeout: 30_000 })
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].webContents.send(`agent:user:${(globalThis as { agentUp?: string }).agentUp}`, { id: 'u-phone', text: 'and from the phone?' })
    )
    await expect(page.locator('.easy-step-waiting:visible')).toContainText('waits for this step')
    await expect(page.locator('[data-testid="sent-line"]:visible')).toContainText('Your message was read. No answer yet', { timeout: 12_000 })
  })
})

// "do you need cloudflare account?" (2026-12-25): 173 s behind a compaction, with "Working 89s" and nothing else.
const Q = 'do you need a cloudflare account?'
test('a question inside a step is answered beside it, once, and the turn is told', async () => {
  test.setTimeout(120_000)
  await conductor({ FAKE_SIDE: '1' }, async ({ page, say, sent }) => {
    await say('TEST it')
    await expect(page.locator('.easy-step-now:visible').first()).toContainText('swift test', { timeout: 30_000 })
    await say(Q)
    await expect(page.locator('.easy-step-waiting:visible')).toContainText('waits for this step')
    const answer = page.locator('.easy-msg:visible', { hasText: 'No Cloudflare account is needed.' })
    await expect(answer).toHaveCount(1, { timeout: 6000 })
    // The step runs on, and nothing of the person's waits for it any more.
    await expect(page.locator('.easy-step-now:visible').first()).toContainText('swift test')
    await expect(page.locator('.easy-step-waiting:visible')).toHaveCount(0)
    await shoot(page, 'quick-answer')
    await say('Be sure to delete some closed agents')
    await expect(page.locator('.easy-msg:visible', { hasText: 'Got it. I take this up as soon as the running step lets me.' })).toHaveCount(1, { timeout: 6000 })
    await expect(page.getByText('I deleted them')).toHaveCount(0)
    await shoot(page, 'quick-order')
    // The turn reads both: silent about the first, its own words about the order.
    await expect(page.locator('.easy-msg:visible', { hasText: 'From the turn itself.' })).toHaveCount(1, { timeout: 20_000 })
    expect(sent().filter((t) => t.endsWith(Q))).toHaveLength(2)
    expect(sent().filter((t) => t.endsWith(Q))[1]).toMatch(/already showed them this quick reply/)
    // The saved chat has it too, once.
    await page.waitForTimeout(1500)
    await page.reload()
    await expect(answer).toHaveCount(1, { timeout: 30_000 })
  })
})

// Re-review of aa267f3c: the quick answer to a later question took the order's row, its move and its end away.
const ORDER = 'Be sure to delete some closed agents'
const waits = (page: Page): ReturnType<Page['locator']> => page.locator('.easy-step-waiting:visible', { hasText: 'this step' })
const quickAnswer = (page: Page): ReturnType<Page['locator']> => page.locator('.easy-msg:visible', { hasText: 'No Cloudflare account is needed.' })
const startBuild = async ({ page, say }: Ctx): Promise<void> => {
  await say('BUILD it')
  await expect(page.locator('.easy-step-now:visible').first()).toContainText('npm run build', { timeout: 30_000 })
}
const stillWaits = async (page: Page, words: string): Promise<void> => {
  await page.waitForTimeout(500)
  await expect(waits(page)).toContainText(words)
  await expect(page.getByRole('button', { name: 'Answer now' })).toBeVisible()
}
test('an order, then a question answered on the side: the order still waits, its step is asked to move, then ended', async () => {
  test.setTimeout(120_000)
  await conductor({ FAKE_SIDE: '1' }, async (c) => {
    const { page, say, sent } = c
    await startBuild(c)
    await say(ORDER)
    await expect(page.locator('.easy-msg:visible', { hasText: 'Got it.' })).toHaveCount(1, { timeout: 6000 })
    await say(Q)
    await expect(quickAnswer(page)).toHaveCount(1, { timeout: 6000 })
    await stillWaits(page, 'Your message waits')
    await shoot(page, 'order-still-waits')
    await expect.poll(() => sent().filter((t) => t.startsWith('MOVE')).length, { timeout: 15_000 }).toBeGreaterThan(0)
    await expect(paused(page)).toHaveCount(1, { timeout: 40_000 })
    // Handed on once, as something not done.
    await expect.poll(() => sent().at(-1)).toMatch(/NOT done[\s\S]*closed agents/)
  })
})

test('an order, a question answered on the side, another order: both orders wait', async () => {
  test.setTimeout(120_000)
  await conductor({ FAKE_SIDE: '1' }, async (c) => {
    const { page, say } = c
    await startBuild(c)
    await say(ORDER)
    await expect(page.locator('.easy-msg:visible', { hasText: 'Got it.' })).toHaveCount(1, { timeout: 6000 })
    await say(Q)
    await expect(quickAnswer(page)).toHaveCount(1, { timeout: 6000 })
    await say('and archive the old ones')
    await stillWaits(page, 'Your 2 messages')
    await shoot(page, 'two-orders-wait')
  })
})

test('a picture, then a question about it: no guess on the side, and both wait', async () => {
  test.setTimeout(120_000)
  await conductor({ FAKE_SIDE: '1' }, async (c) => {
    const { page, say } = c
    await startBuild(c)
    await page.locator('textarea.easy-input:visible').first().evaluate(async (el) => {
      const cv = document.createElement('canvas')
      cv.width = cv.height = 60
      const g = cv.getContext('2d')!
      g.fillStyle = '#c33'
      g.fillRect(0, 0, 60, 60)
      const blob = await new Promise<Blob>((r) => cv.toBlob((b) => r(b!), 'image/png'))
      const data = new DataTransfer()
      data.items.add(new File([blob], 'shot.png', { type: 'image/png' }))
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    })
    await page.waitForTimeout(500)
    await say('look at this')
    await say(Q)
    await page.waitForTimeout(4000)
    await expect(quickAnswer(page)).toHaveCount(0)
    await stillWaits(page, 'Your 2 messages')
    await shoot(page, 'picture-then-question')
  })
})

test('while it makes room: said within two seconds, and answered from the saved conversation', async () => {
  test.setTimeout(120_000)
  await conductor({ FAKE_SIDE: '1' }, async ({ page, say, phoneLog }) => {
    await say('FULL up')
    await expect(page.locator('[data-testid="sent-line"]:visible')).toContainText('Tidying up its memory', { timeout: 30_000 })
    await say(Q)
    await expect(page.locator('[data-testid="sent-line"]:visible')).toContainText('Tidying up its memory', { timeout: 2000 })
    await expect(page.locator('.easy-msg:visible', { hasText: 'No, from the saved chat.' })).toHaveCount(1, { timeout: 8000 })
    await shoot(page, 'quick-making-room')
    await page.waitForTimeout(12_000)
    await expect(page.locator('.easy-msg:visible', { hasText: 'From the turn itself.' })).toHaveCount(0)
    // The phone says why nothing comes, once, where the message waits.
    const log = phoneLog()
    expect(log.filter((t) => /^Tidying up its memory, your message is next\. This takes one to three minutes \(since .+\)\.$/.test(t))).toHaveLength(1)
    expect(log.findLastIndex((t) => t.startsWith('Tidying up'))).toBeLessThan(log.findLastIndex((t) => t.startsWith('Compacted:')))
  })
})

test('a window that opens on a turn already running knows its step', async () => {
  test.setTimeout(120_000)
  await conductor({}, async ({ page, app, say }) => {
    await noteAgent(app)
    await say('BUILD it')
    await expect(page.locator('.easy-step-now:visible').first()).toContainText('npm run build', { timeout: 30_000 })
    // Let go by the window, as a run is that main started or that was left for another chat: it runs on.
    const id = await app.evaluate(() => (globalThis as { agentUp?: string }).agentUp!)
    await page.evaluate((a) => window.cove.agentRelease(a, 'e2e'), id)
    await page.waitForTimeout(6000)
    await page.reload()
    await expect(page.locator('[data-testid="sent-line"]:visible')).toContainText('A step runs: npm run build', { timeout: 30_000 })
    // Since the turn began, not since this window looked.
    const secs = async (): Promise<number> => Number(/Working (\d+)s/.exec(await page.locator('.easy-thinking:visible').innerText())?.[1] ?? 0)
    await expect.poll(secs).toBeGreaterThanOrEqual(6)
    await say(Q)
    await expect(page.locator('.easy-step-waiting:visible')).toContainText('npm run build', { timeout: 3000 })
    expect(await secs()).toBeGreaterThanOrEqual(6)
    await shoot(page, 'joined')
  })
})

const compacts = (sent: () => string[]): number => sent().filter((t) => t === '/compact').length
/** Enough messages that the chat scrolls. */
const fill = async ({ page, say }: Ctx): Promise<void> => {
  for (let i = 0; i < 14; i++) await say(`a LONG n${i}`)
  await expect(page.locator('.easy-msg:visible', { hasText: 'Reply to n13' })).toHaveCount(1, { timeout: 30_000 })
}

// The independent review of 4fc1f0df + c7b65a3f: its probes, as tests.
for (const how of ['text', 'error'])
  test(`a compaction of ours that makes no room is not started again and again (${how})`, async () => {
    test.setTimeout(120_000)
    await conductor({ FAKE_TIDY: how, COVE_E2E_TIDY_QUIET_MS: '3000' }, async ({ page, say, sent }) => {
      await say('a LONG one')
      await expect.poll(() => compacts(sent), { timeout: 40_000 }).toBe(1)
      // By its words: a long chat draws only a part of its list, so their number says nothing.
      const notices = (): Promise<string[]> => page.locator('[data-testid="system-notice"]:visible').allTextContents()
      const before = await notices()
      await page.waitForTimeout(45_000)
      expect(compacts(sent)).toBe(1)
      const later = (await notices()).filter((t) => !before.includes(t))
      console.log(how, 'notices since:', JSON.stringify(later.map((t) => t.slice(0, 160))))
      expect(later.filter((t) => /compact|summary|reconnect|session ended|error|tidying/i.test(t))).toEqual([])
      // In a real project the app's own reminders come meanwhile, and the stand-in leaves those open.
      if (!DATA) await expect(page.locator('.easy-thinking:visible')).toHaveCount(0)
      await say('and a LONG two')
      await expect(page.locator('.easy-msg:visible', { hasText: 'Reply to two' })).toHaveCount(1, { timeout: 5000 })
    })
  })

test('a message sent before the compaction says that it began: answered on the side when that goes on', async () => {
  test.setTimeout(120_000)
  await conductor({ FAKE_SIDE: '1', FAKE_TIDY: 'late', COVE_E2E_TIDY_QUIET_MS: '3000' }, async ({ page, say, sent }) => {
    await say('a LONG one')
    await expect.poll(() => compacts(sent), { timeout: 40_000, intervals: [50] }).toBe(1)
    const at = Date.now()
    await say(Q)
    await expect(page.locator('.easy-msg:visible', { hasText: 'No, from the saved chat.' })).toHaveCount(1, { timeout: 12_000 })
    console.log('late start: answered after ms', Date.now() - at)
    await expect(page.locator('[data-testid="sent-line"]:visible')).toHaveCount(0)
    await shoot(page, 'late-answered')
  })
})

test('"tidying up" comes into view in a long chat, and never pulls down who scrolled up', async () => {
  test.setTimeout(150_000)
  for (const up of [false, true])
    await conductor({ COVE_E2E_TIDY_QUIET_MS: '4000' }, async (c) => {
      const { page } = c
      if (DATA) await c.say('a LONG one')
      else await fill(c)
      const scroll = page.locator('.easy-scroll:visible').first()
      const place = (): Promise<{ top: number; left: number }> => scroll.evaluate((el) => ({ top: el.scrollTop, left: el.scrollHeight - el.clientHeight - el.scrollTop }))
      await expect.poll(async () => (await place()).top, { timeout: 30_000 }).toBeGreaterThan(50)
      if (up) {
        await scroll.hover()
        await page.mouse.wheel(0, -400)
        await page.waitForTimeout(400)
      }
      const before = await place()
      const row = page.locator('.easy-step-now:visible', { hasText: 'tidying up its memory' })
      await expect(row).toHaveCount(1, { timeout: 40_000 })
      await page.waitForTimeout(300)
      const below = await row.evaluate((el) => el.getBoundingClientRect().bottom - el.closest('.easy-scroll')!.getBoundingClientRect().bottom)
      console.log(up ? 'scrolled up' : 'at the end', 'before', before, 'after', await place(), 'row below the edge by', below)
      if (up) expect(Math.abs((await place()).top - before.top)).toBeLessThan(2)
      else expect(below).toBeLessThanOrEqual(1)
      await shoot(page, up ? 'tidying-scrolled-up' : 'tidying-long')
    })
})

// 2026-12-28, "The agent is hanging again": made room by itself while nobody wrote, and gives way to who writes.
test('a long conversation is tidied up in a quiet moment, and the person who writes meanwhile is answered at once', async () => {
  test.setTimeout(120_000)
  await conductor({ COVE_E2E_TIDY_QUIET_MS: '3000' }, async ({ page, say, sent }) => {
    await say('a LONG one')
    await expect(page.locator('.easy-msg:visible', { hasText: 'Reply to one' })).toHaveCount(1, { timeout: 30_000 })
    await expect.poll(() => sent().filter((t) => t === '/compact').length, { timeout: 15_000 }).toBe(1)
    // Said beside "Working", in plain words.
    await expect(page.locator('.easy-step-now:visible')).toContainText('tidying up its memory', { timeout: 10_000 })
    await shoot(page, 'tidying')
    const at = Date.now()
    await say('and a LONG two')
    await expect(page.locator('.easy-msg:visible', { hasText: 'Reply to two' })).toHaveCount(1, { timeout: 5000 })
    console.log('answered after ms', Date.now() - at)
    expect(sent().filter((t) => t === 'CANCELED')).toHaveLength(1)
    expect(sent().filter((t) => t.endsWith('and a LONG two'))).toHaveLength(1)
    await expect(page.getByText('Compaction canceled')).toHaveCount(0)
    await page.waitForTimeout(1500)
    await expect(page.locator('[data-testid="sent-line"]:visible')).toHaveCount(0)
    await shoot(page, 'gave-way')
  })
})
