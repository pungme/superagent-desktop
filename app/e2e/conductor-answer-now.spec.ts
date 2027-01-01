import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OWN_HOOK_JS } from '../src/test/own-app'

/**
 * A short question must not cost a Conductor the build it is running (2026-12-23, "why does it says
 * interrupted?": "fixed?" cut a test build). The step moves to the background and the question is
 * answered; only a step that cannot move is cut, and Main is told to start it again.
 * INT_SHOTS=<dir>: light and dark. CLAUDE_LIVE=1: the real thing with a real Claude.
 */
const SHOTS = process.env.INT_SHOTS
const MOVED = 'Answering you. The step keeps running meanwhile.'
const PAUSED = 'Paused what it was doing to answer you.'

const WAITS = 'Stopping it would also end what runs in the background.'
/** COVE_APP_OUT=<dir>: run a build of an older version (made inside app/). */
const OUT = process.env.COVE_APP_OUT ?? 'out'

/**
 * Stands in for claude: one build step, and a lookup that never moves. FAKE_MOVES: the build can move to the
 * background, once it has been asked FAKE_REFUSES times. FAKE_ENDS: it knows `perTaskStopAffordance` and
 * `cancel_queued`, as 2.1.357 does. FAKE_LOOKUP_MS: the lookup ends by itself. FAKE_APPROVAL: it needs a yes.
 * KEYBOX: ask_for_key through the app's own server; the call ends after FAKE_KEY_MS, the box stays open.
 */
const FAKE = `#!${process.execPath}
${OWN_HOOK_JS}const fs = require('fs')
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.1.357 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (args[0] === 'mcp' || args[0] === 'update' || !args.includes('stream-json')) process.exit(0)
const r = args.indexOf('--resume')
const sid = r >= 0 ? args[r + 1] : 's-' + process.pid
const note = (o) => fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ pid: process.pid, ...o }) + '\\n')
const out = (o) => process.stdout.write(JSON.stringify({ session_id: sid, ...o }) + '\\n')
const say = (text) => {
  out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'text', text }] } })
  out({ type: 'result', subtype: 'success', is_error: false, result: text, duration_api_ms: 900 })
}
const ends = process.env.FAKE_ENDS === '1'
out({ type: 'system', subtype: 'init', model: 'claude-opus-5-6', tools: [], ...(ends ? { capabilities: ['interrupt_receipt_v1', 'interrupt_cancel_queued_v1'] } : {}) })
let busy = false
let looking = false
let refusals = Number(process.env.FAKE_REFUSES || 0)
let queue = []
const lookupEnds = (content, is_error) => {
  busy = looking = false
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu2', content, is_error }] } })
}
const RAW = "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed."
let order = false
const orderEnds = (content, is_error) => {
  order = false
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu3', content, is_error }] } })
}
const read = (text) => {
  note({ read: text })
  say(text.includes('the date') ? 'It is Wednesday. The build goes on.' : 'Not yet. The fix is written. I am starting the test build again now.')
}
process.on('SIGINT', () => process.exit(0))
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const m = JSON.parse(buf.slice(0, nl)); buf = buf.slice(nl + 1)
    if (m.type === 'control_request' && m.request.subtype === 'initialize')
      out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } })
    if (ends && m.type === 'control_request' && m.request.cancel_queued) {
      queue = []
      out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { still_queued: [], cancelled: [] } } })
      lookupEnds('[Request interrupted by user for tool use]', true)
      out({ type: 'result', subtype: 'error_during_execution', is_error: true })
    }
    // Stop, as 2.1.358 answers it: the running call, and the one behind it that never ran.
    if (order && m.type === 'control_request' && m.request.subtype === 'interrupt') {
      out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: RAW + ' Correction to the text above: this call was stopped while running, not refused before it ran.', is_error: true }] } })
      orderEnds(RAW, true)
    }
    if (m.type === 'control_request' && m.request.subtype === 'background_tasks') {
      const moved = process.env.FAKE_MOVES === '1' && busy && m.request.tool_use_id === 'tu1' && refusals-- <= 0
      note({ move: m.request.tool_use_id, moved })
      if (moved) {
        out({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'b1', task_type: 'local_bash', description: 'Build the app' }] })
        out({ type: 'system', subtype: 'task_updated', task_id: 'b1', patch: { is_backgrounded: true } })
      }
      out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: moved ? {} : { backgrounded: false } } })
      if (moved) {
        busy = false
        queue = []
        out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'Command was manually backgrounded by user with ID: b1. Output is being written to: /nowhere/b1.output' }] } })
        if (order) { note({ ordered: true }); orderEnds('Sent to #149. [agent:c-149]', false) }
        setTimeout(() => say('Not yet. The fix is written; the test build is still running and I will tell you when it is done.'), 1500)
      }
    }
    if (m.type !== 'user') continue
    const text = [].concat(m.message.content).map((p) => p.text || p).join('')
    note({ text })
    if (busy) {
      queue.push(text)
      continue
    }
    if (text.includes('HANDOVER')) {
      // An order alone, slow to answer. It cannot move to the background.
      busy = true
      out({ type: 'assistant', message: { id: 'm4', role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'tool_use', id: 'tu4', name: 'mcp__cove-browser__conductor_send_to_session', input: { ticket: 149, text: 'Keep only the iOS part going.' } }] } })
      setTimeout(() => {
        busy = false
        out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu4', content: 'Sent to #149. [agent:c-149]' }] } })
        read(queue.splice(0).join(' '))
      }, 14000)
    } else if (text.includes('KEYBOX')) {
      busy = true
      const raw = args[args.indexOf('--mcp-config') + 1]
      const server = Object.values(JSON.parse(raw.trim().startsWith('{') ? raw : fs.readFileSync(raw, 'utf8')).mcpServers).find((x) => x.url)
      const call = new AbortController()
      out({ type: 'assistant', message: { id: 'm3', role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'tool_use', id: 'tu2', name: 'mcp__cove-browser__ask_for_key', input: { reason: 'To read the log' } }] } })
      setTimeout(() => { call.abort(); lookupEnds('The box is still open'); queue = []; say('I carry on without the key.') }, Number(process.env.FAKE_KEY_MS))
      fetch(server.url, { method: 'POST', signal: call.signal, headers: { ...server.headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ask_for_key', arguments: { reason: 'To read the log', keys: [{ name: 'log token' }] } } }) }).catch(() => {})
    } else if (text.includes('LOOKUP')) {
      busy = looking = true
      const name = process.env.FAKE_APPROVAL ? 'mcp__cove-browser__run_with_key' : 'mcp__cove-browser__mail_search'
      out({ type: 'assistant', message: { id: 'm2' + Math.random(), role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'tool_use', id: 'tu2', name, input: { query: 'invoices' } }] } })
      if (process.env.FAKE_LOOKUP_MS) setTimeout(() => { if (looking) { lookupEnds('3 invoices'); read(queue.splice(0).join(' ')) } }, Number(process.env.FAKE_LOOKUP_MS))
      if (process.env.FAKE_APPROVAL)
        fetch(ownHook() + '/PermissionRequest', { method: 'POST', headers: { 'content-type': 'application/json', 'x-cove-workspace': process.env.COVE_WORKSPACE_ID }, body: JSON.stringify({ session_id: sid, tool_name: name, tool_input: { command: 'deploy' } }) })
          .then(async (r) => note({ approved: 'said ' + (await r.text()) }), (e) => note({ approved: 'failed ' + e }))
    } else if (text.includes('BUILD')) {
      busy = true
      // A background sub-agent whose own command is still open when the build starts.
      if (text.includes('HELPER')) {
        out({ type: 'assistant', message: { id: 'm5', role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'tool_use', id: 'ag1', name: 'Agent', input: { description: 'Read the logs', prompt: 'x', run_in_background: true } }] } })
        out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'ag1', content: 'Async agent launched successfully.' }] } })
        out({ type: 'assistant', parent_tool_use_id: 'ag1', message: { id: 'm6', role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'tool_use', id: 'sub1', name: 'Bash', input: { command: 'grep -r failure logs' } }] } })
      }
      out({ type: 'assistant', message: { id: 'm1', role: 'assistant', model: 'claude-opus-5-6', content: [
        { type: 'text', text: "The shared packages folder is outdated, so I'm installing this branch's own set." },
        { type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'npm ci && npm run build', description: 'Build the app' } } ] } })
      // An order to an agent made in the same message: it runs once the build has ended or moved.
      if (text.includes('ORDER')) {
        order = true
        out({ type: 'assistant', message: { id: 'm1', role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'tool_use', id: 'tu3', name: 'mcp__cove-browser__conductor_send_to_session', input: { ticket: 149, text: 'The web part goes live now. Keep only the iOS part going.' } }] } })
      }
      out({ type: 'system', subtype: 'task_started', task_id: 'b1', tool_use_id: 'tu1', description: 'Build the app', is_backgrounded: false, task_type: 'local_bash' })
    } else read(text)
  }
})
`
type Line = { pid: number; text?: string; read?: string; move?: string; moved?: boolean; approved?: string; ordered?: boolean }

async function main(
  env: Record<string, string>,
  run: (c: { page: Page; proj: string; say: (t: string, key?: string) => Promise<void>; lines: () => Line[]; log: () => string }) => Promise<void>
): Promise<void> {
  const tmp = mkdtempSync(join(tmpdir(), 'cove-int-live-'))
  const [proj, data] = [join(tmp, 'proj'), join(tmp, 'data')]
  mkdirSync(proj)
  writeFileSync(join(tmp, 'claude'), FAKE)
  chmodSync(join(tmp, 'claude'), 0o755)
  const entry = join(__dirname, '..', OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const fake: Record<string, string> = env.LIVE
    ? {}
    : { COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'), COVE_E2E_AGY_BIN: '/usr/bin/false', FAKE_LOG: join(tmp, 'log') }
  const app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', entry],
    env: { ...process.env, COVE_E2E_QUIET: '1', COVE_NO_GIT_FETCH: '1', COVE_USER_DATA: data, COVE_E2E_PROJECT: proj, NODE_ENV: 'production', ...fake, ...env }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.evaluate(async () => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
      localStorage.setItem('cove.connectionsOffered', '1')
      const tree = await window.cove.storeTree()
      await window.cove.conductorEnable(tree.flatMap((g) => g.workspaces).find((w) => w.path.endsWith('/proj'))!.id, [])
    })
    await page.reload()
    await page.getByTestId('sidebar-conductor-row').first().locator('.sidebar-conductor-name').click()
    const input = page.locator('textarea.easy-input:visible').first()
    await expect(input).toBeVisible({ timeout: 20_000 })
    await run({
      page,
      proj,
      say: async (text, key = 'Enter') => {
        await input.fill(text)
        await input.press(key)
      },
      lines: () =>
        existsSync(join(tmp, 'log'))
          ? readFileSync(join(tmp, 'log'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Line)
          : [],
      log: () => readFileSync(join(data, 'agents.log'), 'utf8')
    })
  } finally {
    await app.close()
  }
}

async function shoot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
    await page.waitForTimeout(400)
    await page.screenshot({ path: join(SHOTS, `${name}-${theme}.png`) })
  }
}
const line = (page: Page, text: string): ReturnType<Page['locator']> =>
  page.locator('[data-testid="system-notice"]:visible').filter({ hasText: text })

for (const how of ['button', 'cmd-enter'] as const)
  test(`the build moves to the background and the question is answered (${how})`, async () => {
    test.setTimeout(90_000)
    await main({ FAKE_MOVES: '1' }, async ({ page, say, lines, log }) => {
      await say('BUILD it and test it')
      await expect(page.locator('.easy-step-now:visible').first()).toContainText('npm ci', { timeout: 30_000 })
      if (how === 'button') {
        await say('fixed?')
        await page.getByRole('button', { name: 'Answer now' }).click()
      } else await say('fixed?', 'Meta+Enter')
      await expect(line(page, MOVED)).toHaveCount(1)
      await expect(page.locator('.easy-msg:visible', { hasText: 'still running' })).toHaveCount(1, { timeout: 15_000 })
      await expect(page.getByText(/running in background/i).first()).toBeVisible()
      // The whole line fits, and the pill counts from the build's own start.
      expect(await line(page, MOVED).getByTestId('system-notice-label').evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true)
      await shoot(page, `moved-${how}`)
      expect(new Set(lines().map((l) => l.pid)).size).toBe(1)
      expect(lines().filter((l) => l.text?.includes('fixed?'))).toHaveLength(1)
      expect(log()).toMatch(new RegExp(`background-step .* why=${how === 'button' ? 'answer-button' : how} moved=true`))
      expect(log()).not.toMatch(/ interrupt /)
    })
  })

// 2026-12-24, "what is going on with the conductor": the order, still waiting its turn, was taken for the step that ran.
test('a build with an order behind it: the build moves, the order goes out once, nothing is cut', async () => {
  test.setTimeout(90_000)
  await main({ FAKE_MOVES: '1' }, async ({ page, say, lines, log }) => {
    await say('BUILD it and ORDER the agent on')
    await expect(page.locator('.easy-step-now:visible').first()).toContainText('npm ci', { timeout: 30_000 })
    await say('deploy everything please')
    await expect(line(page, MOVED)).toHaveCount(1, { timeout: 45_000 })
    await expect(page.locator('.easy-msg:visible', { hasText: 'still running' })).toHaveCount(1, { timeout: 15_000 })
    expect(lines().flatMap((l) => (l.move ? [l.move] : []))).toEqual(['tu1'])
    expect(lines().filter((l) => l.ordered)).toHaveLength(1)
    expect(log()).not.toMatch(/ interrupt /)
    await expect(page.locator('[data-testid="receipt"]:visible')).toHaveCount(1)
    await expect(page.locator('[data-testid="receipt-failed"]:visible')).toHaveCount(0)
    await shoot(page, 'order-sent')
  })
})

test("a sub-agent's open command is not taken for the Conductor's own step", async () => {
  test.setTimeout(90_000)
  await main({ FAKE_MOVES: '1' }, async ({ page, say, lines, log }) => {
    await say('BUILD it with a HELPER')
    await expect(stepNow(page)).toContainText('npm ci', { timeout: 20_000 })
    await say('fixed?', 'Meta+Enter')
    await expect(line(page, MOVED)).toHaveCount(1, { timeout: 15_000 })
    expect(lines().flatMap((l) => (l.move ? [l.move] : []))).toEqual(['tu1'])
    expect(log()).not.toMatch(/ interrupt /)
  })
})

for (const how of ['answer-button', 'cmd-enter'] as const)
  test(`an order under way is finished first, and the chat says so (${how})`, async () => {
    test.setTimeout(90_000)
    await main({}, async ({ page, say, lines, log }) => {
      await say('HANDOVER please')
      await expect(stepNow(page)).toContainText('Keep only the iOS', { timeout: 20_000 })
      await say('and the date?', how === 'cmd-enter' ? 'Meta+Enter' : 'Enter')
      const waiting = page.locator('.easy-step-waiting:visible')
      await expect(waiting).toBeVisible()
      // Nothing on the row is wider than the chat: pressing its button had pushed the whole chat sideways.
      const wide = await waiting.evaluate((el) => {
        let box: HTMLElement | null = el as HTMLElement
        while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement
        const right = box!.getBoundingClientRect().left + box!.clientWidth
        const out = [...box!.querySelectorAll('*')].filter((e) => e.getBoundingClientRect().right > right + 0.5 && !e.closest('.easy-step-waiting-what'))
        return { over: box!.scrollWidth - box!.clientWidth, who: out.map((e) => e.className).slice(0, 6) }
      })
      expect(wide).toEqual({ over: 0, who: [] })
      if (how === 'answer-button') await page.getByRole('button', { name: 'Answer now' }).click()
      await expect(waiting).toContainText('Finishing the send first.', { timeout: 5000 })
      await expect(page.getByRole('button', { name: 'Answer now' })).toHaveCount(0)
      await shoot(page, `finishing-${how}`)
      await expect(page.locator('.easy-msg:visible', { hasText: 'It is Wednesday' })).toHaveCount(1, { timeout: 20_000 })
      await expect(waiting).toHaveCount(0)
      expect(runs(lines())).toBe(1)
      expect(log()).not.toMatch(/ interrupt /)
    })
  })

test('Stop with an order that never ran: one plain line, never the CLI\'s own words', async () => {
  test.setTimeout(90_000)
  await main({ FAKE_MOVES: '0' }, async ({ page, say }) => {
    await say('BUILD it and ORDER the agent on')
    await expect(page.locator('.easy-step-now:visible').first()).toContainText('npm ci', { timeout: 30_000 })
    await page.locator('textarea.easy-input:visible').first().press('Meta+.')
    await expect(line(page, 'Stopped.')).toHaveCount(1, { timeout: 15_000 })
    const failed = page.locator('[data-testid="receipt-failed"]:visible')
    await expect(failed).toHaveCount(1)
    await expect(failed).toContainText('It was stopped before it ran.')
    await expect(page.getByText(/want to proceed/)).toHaveCount(0)
    await shoot(page, 'order-stopped')
  })
})

test('a step that cannot move is cut, and Main is told to start it again', async () => {
  test.setTimeout(90_000)
  await main({ FAKE_MOVES: '0' }, async ({ page, say, lines, log }) => {
    await say('BUILD it and test it')
    await expect(page.locator('.easy-step-now:visible').first()).toContainText('npm ci', { timeout: 30_000 })
    await say('fixed?')
    // Nobody presses anything: the 30 s rule.
    await expect(line(page, PAUSED)).toHaveCount(1, { timeout: 45_000 })
    await expect(page.locator('.easy-msg:visible', { hasText: 'starting the test build again' })).toHaveCount(1, { timeout: 15_000 })
    await shoot(page, 'paused')
    const next = lines().filter((l) => l.pid !== lines()[0].pid && l.text)
    expect(next.map((l) => l.text!.match(/npm ci && npm run build|fixed\?/g)).flat()).toEqual(['npm ci && npm run build', 'fixed?'])
    expect(log()).toMatch(/ interrupt .* why=30s-rule/)
  })
})

type Ctx = Parameters<Parameters<typeof main>[1]>[0]
const stepNow = (page: Page): ReturnType<Page['locator']> => page.locator('.easy-step-now:visible').first()
const pills = (page: Page): ReturnType<Page['getByText']> => page.getByText(/running in background/i)
const stop = (page: Page): Promise<void> => page.locator('textarea.easy-input:visible').first().press('Meta+.')
const runs = (lines: Line[]): number => new Set(lines.map((l) => l.pid)).size

/** A build moved to the background, then a step that cannot move. */
async function buildThenLookup({ page, say }: Ctx): Promise<void> {
  await say('BUILD it and test it')
  await expect(stepNow(page)).toContainText('npm ci', { timeout: 30_000 })
  await say('fixed?', 'Meta+Enter')
  await expect(line(page, MOVED)).toHaveCount(1, { timeout: 15_000 })
  await expect(page.locator('.easy-msg:visible', { hasText: 'still running' })).toHaveCount(1, { timeout: 15_000 })
  await expect(pills(page).first()).toBeVisible()
  await say('LOOKUP the invoices')
  await expect(stepNow(page)).toBeVisible({ timeout: 15_000 })
}

// Review 627: the second question cut the run, and the build that had been moved died with it.
for (const how of ['30s-rule', 'answer-button', 'cmd-enter'] as const)
  test(`a build in the background outlives a question during a step that cannot move (${how})`, async () => {
    test.setTimeout(120_000)
    await main({ FAKE_MOVES: '1', FAKE_ENDS: '1', COVE_E2E_CLAUDE_DECLARE: '1' }, async (c) => {
      const { page, say, lines, log } = c
      await buildThenLookup(c)
      await say('first the old way')
      await say('no: and the date?', how === 'cmd-enter' ? 'Meta+Enter' : 'Enter')
      if (how === 'answer-button') await page.getByRole('button', { name: 'Answer now' }).click()
      await expect(line(page, PAUSED)).toHaveCount(1, { timeout: 45_000 })
      await page.waitForTimeout(4000)
      // The same process, so the build in it lives, and its pill stays.
      expect(runs(lines())).toBe(1)
      expect(log()).not.toMatch(/ interrupt /)
      expect(log()).toMatch(new RegExp(`end-step .* why=${how} ended=true`))
      await expect(page.locator('.easy-msg:visible', { hasText: 'It is Wednesday' })).toHaveCount(1)
      await expect(pills(page).first()).toBeVisible()
      await expect(page.locator('.easy-step-waiting:visible')).toHaveCount(0)
      await shoot(page, `kept-${how}`)
      // One message, in the order sent, behind what was cut.
      const read = lines().flatMap((l) => (l.read?.includes('the date') ? [l.read] : []))
      expect(read).toHaveLength(1)
      expect(read[0].match(/mail_search|first the old way|and the date\?/g)).toEqual(['mail_search', 'first the old way', 'and the date?'])
      // Stop still stops everything.
      await say('LOOKUP more')
      await expect(stepNow(page)).toBeVisible({ timeout: 15_000 })
      await stop(page)
      await expect(line(page, 'Stopped.')).toHaveCount(1, { timeout: 15_000 })
      await expect(pills(page)).toHaveCount(0)
      expect(log()).toMatch(/ interrupt .* why=stop/)
      const gone = (): boolean => {
        try {
          process.kill(lines()[0].pid, 0)
          return false
        } catch {
          return true
        }
      }
      await expect.poll(gone, { timeout: 5000 }).toBe(true)
    })
  })

test('a CLI that cannot end only the step: the message waits, says so, and is read when the step ends', async () => {
  test.setTimeout(120_000)
  await main({ FAKE_MOVES: '1', FAKE_LOOKUP_MS: '48000' }, async (c) => {
    const { page, say, lines, log } = c
    await buildThenLookup(c)
    await say('and the date?')
    await expect(page.locator('.easy-step-waiting:visible')).toContainText(WAITS, { timeout: 45_000 })
    await expect(page.getByRole('button', { name: 'Answer now' })).toHaveCount(0)
    await shoot(page, 'waits')
    await expect(page.locator('.easy-msg:visible', { hasText: 'It is Wednesday' })).toHaveCount(1, { timeout: 30_000 })
    expect(runs(lines())).toBe(1)
    expect(log()).not.toMatch(/ interrupt /)
    await expect(pills(page).first()).toBeVisible()
    await expect(line(page, PAUSED)).toHaveCount(0)
  })
})

test('a shell step that has only just started is asked again before anything is cut', async () => {
  test.setTimeout(90_000)
  await main({ FAKE_MOVES: '1', FAKE_REFUSES: '4' }, async ({ page, say, lines, log }) => {
    await say('BUILD it and test it')
    await expect(stepNow(page)).toContainText('npm ci', { timeout: 30_000 })
    await say('fixed?', 'Meta+Enter')
    await expect(line(page, MOVED)).toHaveCount(1, { timeout: 15_000 })
    expect(lines().flatMap((l) => (l.move ? [l.moved] : []))).toEqual([false, false, false, false, true])
    expect(runs(lines())).toBe(1)
    expect(log()).not.toMatch(/ interrupt /)
  })
})

test('a step that waits for the person to approve it is not cut by the 30 s rule', async () => {
  test.setTimeout(150_000)
  await main({ FAKE_APPROVAL: '1' }, async ({ page, say, lines, log }) => {
    await say('LOOKUP with the key')
    const allow = page.getByRole('button', { name: /^(Allow|Approve)/ }).first()
    await expect(allow).toBeVisible({ timeout: 30_000 })
    // The box does not take text in the card's first moments.
    const box = page.locator('textarea.easy-input:visible').first()
    await expect(async () => {
      await box.fill('and the date?')
      await expect(box).toHaveValue('and the date?', { timeout: 300 })
    }).toPass({ timeout: 10_000 })
    await box.press('Enter')
    await expect(page.locator('.easy-step-waiting:visible')).toContainText('Your message waits', { timeout: 5000 })
    await page.waitForTimeout(38_000)
    expect(log()).not.toMatch(/ (interrupt|end-step) /)
    await shoot(page, 'approval')
    // Allowed now, it starts now: not cut a second later either.
    await allow.click()
    await expect.poll(() => lines().some((l) => l.approved)).toBe(true)
    const yes = Date.now()
    await page.waitForTimeout(5000)
    expect(log()).not.toMatch(/ (interrupt|end-step) /)
    // The thirty seconds start again from the yes.
    await expect(line(page, PAUSED)).toHaveCount(1, { timeout: 45_000 })
    expect(Date.now() - yes).toBeGreaterThan(28_000)
  })
})

test('a key box left open does not hold up the 30 s rule for another step', async () => {
  test.setTimeout(120_000)
  await main({ FAKE_MOVES: '0', FAKE_KEY_MS: '3000' }, async ({ page, say, log }) => {
    await say('KEYBOX please')
    await expect(page.locator('.easy-msg:visible', { hasText: 'I carry on without the key' })).toHaveCount(1, { timeout: 20_000 })
    await expect(page.getByText('log token').first()).toBeVisible()
    await say('BUILD it and test it')
    await expect(page.getByText('npm ci && npm run build').first()).toBeVisible({ timeout: 30_000 })
    await say('fixed?')
    await expect(line(page, PAUSED)).toHaveCount(1, { timeout: 45_000 })
    expect(log()).toMatch(/ interrupt .* why=30s-rule/)
    await expect(page.getByText('log token').first()).toBeVisible()
  })
})

test('the step that asks for the key is not cut while its box is open', async () => {
  test.setTimeout(120_000)
  await main({ FAKE_KEY_MS: '50000' }, async ({ page, say, log }) => {
    await say('KEYBOX please')
    await expect(page.getByText('log token').first()).toBeVisible({ timeout: 20_000 })
    const box = page.locator('textarea.easy-input:visible').first()
    await expect(async () => {
      await box.fill('and the date?')
      await expect(box).toHaveValue('and the date?', { timeout: 300 })
    }).toPass({ timeout: 10_000 })
    await box.press('Enter')
    await expect(page.locator('.easy-step-waiting:visible')).toContainText('Your message waits', { timeout: 5000 })
    await page.waitForTimeout(36_000)
    expect(log()).not.toMatch(/ (interrupt|end-step|background-step) /)
  })
})

for (const kind of ['shell', 'agent'] as const)
  test(`live: a question during a step that cannot move leaves the background ${kind} running`, async () => {
    test.skip(process.env.CLAUDE_LIVE !== '1', 'set CLAUDE_LIVE=1 (spends a few tokens)')
    test.setTimeout(240_000)
    await main({ LIVE: '1' }, async ({ page, proj, say, log }) => {
      const has = (f: string): boolean => existsSync(join(proj, f))
      writeFileSync(join(proj, 'build.sh'), 'for i in $(seq 1 20); do sleep 5; echo "step $i of 20"; date >> beat.txt; done\necho built > built.txt\n')
      await say(
        kind === 'shell'
          ? 'Do this yourself, no agent: run the Bash command "bash build.sh" with run_in_background true. Then say "started" and stop.'
          : 'Use the Agent tool with run_in_background true (subagent_type general-purpose) and this prompt: Run exactly "bash build.sh" in the foreground with Bash, timeout 300000, then say finished. Then say "started" and stop.'
      )
      await expect.poll(() => has('beat.txt'), { timeout: 90_000 }).toBe(true)
      // A tool of Superagent's own: it cannot move to the background.
      await say('Now call the browser_wait_for tool once, with text "NEVER-THERE" and timeoutMs 15000. Nothing else.')
      await expect(stepNow(page)).toContainText('NEVER-THERE', { timeout: 60_000 })
      await page.waitForTimeout(2000)
      await say('Forget that lookup, do not start it again. What is 17 + 25? Just the number.', 'Meta+Enter')
      await expect(line(page, PAUSED)).toHaveCount(1, { timeout: 15_000 })
      const answer = page.locator('.easy-msg.easy-assistant:not(.easy-system):visible', { hasText: '42' })
      await expect(answer.first()).toBeVisible({ timeout: 40_000 })
      const early = !has('built.txt')
      await shoot(page, `live-kept-${kind}`)
      await expect.poll(() => has('built.txt'), { timeout: 150_000 }).toBe(true)
      // Its end still wakes the Conductor, which says so by itself.
      const replies = page.locator('.easy-msg.easy-assistant:not(.easy-system):visible')
      await expect.poll(() => replies.count(), { timeout: 45_000 }).toBeGreaterThan(2)
      console.log(kind, 'answered before the build ended:', early, log().split('\n').filter((l) => /end-step|background-step|interrupt/.test(l)).join(' | '))
      console.log(JSON.stringify(await replies.allInnerTexts()))
      expect(early).toBe(true)
      expect(log()).toMatch(/end-step .* ended=true/)
      expect(log()).not.toMatch(/ interrupt /)
    })
  })

test('live: Stop ends the background build too', async () => {
  test.skip(process.env.CLAUDE_LIVE !== '1', 'set CLAUDE_LIVE=1 (spends a few tokens)')
  test.setTimeout(180_000)
  await main({ LIVE: '1' }, async ({ page, proj, say }) => {
    writeFileSync(join(proj, 'build.sh'), 'for i in $(seq 1 120); do sleep 1; date >> beat.txt; done\n')
    await say('Do this yourself, no agent: run the Bash command "bash build.sh" with run_in_background true, then run "sleep 200" in the foreground with Bash (timeout 300000).')
    const beat = join(proj, 'beat.txt')
    await expect.poll(() => existsSync(beat), { timeout: 90_000 }).toBe(true)
    await expect(stepNow(page)).toContainText('sleep', { timeout: 60_000 })
    await stop(page)
    await expect(line(page, 'Stopped.')).toHaveCount(1, { timeout: 15_000 })
    await page.waitForTimeout(3000)
    const at = readFileSync(beat, 'utf8').length
    await page.waitForTimeout(5000)
    expect(readFileSync(beat, 'utf8').length).toBe(at)
  })
})

test('live: a real Conductor answers "fixed?" and its build still finishes', async () => {
  test.skip(process.env.CLAUDE_LIVE !== '1', 'set CLAUDE_LIVE=1 (spends a few tokens)')
  test.setTimeout(240_000)
  await main({ LIVE: '1' }, async ({ page, proj, say, log }) => {
    writeFileSync(join(proj, 'build.sh'), 'for i in $(seq 1 16); do sleep 5; echo "step $i of 16"; done\necho built > built.txt\n')
    await say('Do this yourself, no agent: run the Bash command "bash build.sh" in the foreground (timeout 300000) and wait for it. It is our test build. Then tell me the result.')
    await expect(page.locator('.easy-step-now:visible').first()).toContainText('build.sh', { timeout: 90_000 })
    const replies = page.locator('.easy-msg.easy-assistant:not(.easy-system):visible')
    const before = await replies.count()
    const asked = Date.now()
    await say('fixed?')
    await expect(line(page, MOVED)).toHaveCount(1, { timeout: 45_000 })
    await expect.poll(() => replies.count(), { timeout: 40_000 }).toBeGreaterThan(before)
    const answered = Math.round((Date.now() - asked) / 1000)
    const early = !existsSync(join(proj, 'built.txt'))
    await shoot(page, 'live-moved')
    await expect.poll(() => existsSync(join(proj, 'built.txt')), { timeout: 120_000 }).toBe(true)
    await page.waitForTimeout(12_000)
    console.log('ANSWERED', answered, 's, before the build ended:', early, JSON.stringify(await replies.allInnerTexts()))
    console.log(log().split('\n').filter((l) => /background-step|interrupt|start /.test(l)).join('\n'))
    await shoot(page, 'live-done')
    expect(early).toBe(true)
    expect(log()).not.toMatch(/ interrupt /)
  })
})
