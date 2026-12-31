import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * 2026-12-30, 15:24 to 15:31: a Conductor whose request to Claude had no word for minutes wrote "Got it. I take this
 * up next." under every message, and "stop" was read when that request was over. ANSWERS_SHOTS=<dir>: light and dark.
 * COVE_APP_OUT=<dir>: another build.
 */
const SHOTS = process.env.ANSWERS_SHOTS
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.1.358 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (args[0] === 'mcp' || args[0] === 'update' || !args.includes('stream-json')) process.exit(0)
const r = args.indexOf('--resume')
// A real one takes a moment before it reads anything; a resumed one can take one here too.
if (r >= 0 && process.env.FAKE_BOOT_MS) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, +process.env.FAKE_BOOT_MS)
const sid = r >= 0 ? args[r + 1] : 's-' + process.pid
const out = (o) => process.stdout.write(JSON.stringify({ session_id: sid, parent_tool_use_id: null, ...o }) + '\\n')
let n = 0
// A turn that runs: 'silent' (its request has no word) or 'step'. What comes meanwhile is unread.
let turn = null
let unread = []
// The answer to the stop has no word either.
let mute = false
const say = (text) => {
  out({ type: 'assistant', message: { id: 'a' + n++, role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'text', text }] } })
  out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', duration_api_ms: 900 + n })
}
const read = (text) => {
  fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(text) + '\\n')
  if (/Nobody stopped your work/.test(text) && !/timeline/.test(text)) return setTimeout(() => say('Blue it is. The chart goes on where it stood.'), 900)
  if (/They said stop/.test(text) && mute) {
    mute = false
    out({ type: 'system', subtype: 'status', status: 'requesting' })
    return void (turn = 'silent')
  }
  if (/They said stop/.test(text)) return setTimeout(() => say('Stopped. No agent is running, and nothing opens on your screen.'), 900)
  if (/without windows/.test(text)) return setTimeout(() => say('Every test now runs without windows. Sorry, I should have said so at once.'), 900)
  out({ type: 'system', subtype: 'status', status: 'requesting' })
  if (/greet/.test(text)) {
    // A turn of a few seconds; what waited behind it has a turn of its own then.
    turn = 'busy'
    return void setTimeout(() => { turn = null; say('Hello.'); const next = unread.shift(); if (next) read(next.text) }, 4000)
  }
  if (/timeline/.test(text)) return void (turn = 'silent')
  if (/chart/.test(text)) {
    // One step, then a request without a word.
    turn = 'step'
    out({ type: 'assistant', message: { id: 'm' + n++, role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'tool_use', id: 'tu' + n, name: 'Bash', input: { command: 'npm run chart' } }] } })
    const id = 'tu' + n
    return setTimeout(() => { out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } }); out({ type: 'system', subtype: 'status', status: 'requesting' }) }, 1500)
  }
  if (/merge/.test(text)) {
    turn = 'step'
    return out({ type: 'assistant', message: { id: 'm' + n++, role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'tool_use', id: 'tu' + n, name: 'mcp__cove-browser__conductor_merge_session', input: { ticket: 12 } }] } })
  }
  if (/deploy/.test(text)) {
    turn = 'step'
    const input = { command: 'npm run deploy' }
    out({ type: 'assistant', message: { id: 'm' + n++, role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'tool_use', id: 'tu' + n, name: 'Bash', input }] } })
    const card = { method: 'POST', headers: { 'content-type': 'application/json', 'x-cove-workspace': process.env.COVE_WORKSPACE_ID }, body: JSON.stringify({ session_id: sid, tool_name: 'Bash', tool_input: input }) }
    return void fetch(process.env.COVE_HOOK_URL + '/PermissionRequest', card).then(async (r) => fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify('CARD ' + (await r.text())) + '\\n'))
  }
  if (/film/.test(text)) {
    mute = /long/.test(text)
    turn = 'step'
    return out({ type: 'assistant', message: { id: 'm' + n++, role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'tool_use', id: 'tu' + n, name: 'Bash', input: { command: 'npm run film-test' } }] } })
  }
  say('Hello.')
}
out({ type: 'system', subtype: 'init', model: 'claude-opus-5-6', tools: [], capabilities: ['interrupt_cancel_queued_v1'] })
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

async function conductor(run: (c: { app: ElectronApplication; page: Page; say: (t: string) => Promise<void>; read: () => string[] }) => Promise<void>, env: Record<string, string> = {}): Promise<void> {
  const tmp = mkdtempSync(join(tmpdir(), 'cove-answers-'))
  const [data, proj, home] = ['data', 'lantern', 'home'].map((d) => join(tmp, d))
  for (const d of [data, proj, join(home, '.claude')]) mkdirSync(d, { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  writeFileSync(join(proj, 'README.md'), '# e2e\n')
  writeFileSync(join(tmp, 'claude'), FAKE)
  chmodSync(join(tmp, 'claude'), 0o755)
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_NO_GIT_FETCH: '1',
      COVE_USER_DATA: data,
      COVE_E2E_PROJECT: proj,
      COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'),
      COVE_E2E_CLAUDE_DECLARE: '1',
      COVE_E2E_CODEX_BIN: '/usr/bin/false',
      COVE_E2E_AGY_BIN: '/usr/bin/false',
      FAKE_LOG: join(tmp, 'log'),
      HOME: home,
      NODE_ENV: 'production',
      ...env
    }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.evaluate(async () => {
      for (const [k, v] of [['cove.onboarded', '1'], ['cove.sidebarCollapsed', '0'], ['cove.connectionsOffered', '1']]) localStorage.setItem(k, v)
      await window.cove.conductorEnable((await window.cove.storeTree()).flatMap((g) => g.workspaces).find((w) => w.path.endsWith('/lantern'))!.id, [])
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    await page.getByTestId('sidebar-conductor-row').first().locator('.sidebar-conductor-name').click()
    const input = page.locator('textarea.easy-input:visible').first()
    await run({
      app,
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

test('messages behind a request without a word: one "Got it", and the request is made again with all of them', async () => {
  test.setTimeout(90_000)
  await conductor(async ({ page, say, read }) => {
    await say('Make the timeline taller')
    await expect.poll(() => read().length, { timeout: 30_000 }).toBe(1)
    await say('please test without windows')
    await page.waitForTimeout(300)
    await say('it takes over my screen')
    await say('hello?')
    await expect(msg(page, 'A request to Claude is still running. Your 3 messages go in together next.')).toHaveCount(1, { timeout: 15_000 })
    await page.waitForTimeout(2500)
    await expect(msg(page, 'Got it.')).toHaveCount(1)
    await shoot(page, '1-waiting')
    await expect(msg(page, /Claude gave no answer for 2\d seconds, so I asked again, with your 4 messages\./)).toHaveCount(1, { timeout: 30_000 })
    await expect(page.locator('.easy-composer-stop:visible, [aria-label="Stop"]:visible').first()).toBeVisible()
    await expect(msg(page, 'Every test now runs without windows.')).toHaveCount(1, { timeout: 10_000 })
    await expect(msg(page, 'Got it.')).toHaveCount(1)
    await shoot(page, '2-asked-again')
    // One request, everything in it, in the order it was written.
    expect(read()).toHaveLength(2)
    expect(read()[1]).not.toContain('ASKING THIS AGAIN')
    expect(read()[1].match(/timeline taller|without windows|takes over|hello\?/g)).toEqual(['timeline taller', 'without windows', 'takes over', 'hello?'])
  })
})

for (const then of ['stop', 'And make it blue']) test(`a message that waited has its turn, and that has no word yet: "${then}"`, async () => {
  test.setTimeout(90_000)
  await conductor(async ({ page, say, read }) => {
    await say('greet')
    await expect.poll(() => read().length, { timeout: 30_000 }).toBe(1)
    await say('Make the timeline taller')
    await expect.poll(() => read().length, { timeout: 15_000 }).toBe(2)
    await page.waitForTimeout(2000)
    await say(then)
    if (then === 'stop') {
      await expect(msg(page, 'Stopped what I was doing. I read your message now.')).toHaveCount(1, { timeout: 5000 })
      await expect(msg(page, 'Stopped. No agent is running')).toHaveCount(1, { timeout: 10_000 })
      expect(read()).toHaveLength(3)
      expect(read()[2]).toMatch(/\n\nstop$/)
      await expect(page.locator('.easy-stop:visible')).toHaveCount(0)
      return shoot(page, '9-waited-stop')
    }
    await expect(msg(page, /Claude gave no answer for 2\d seconds, so I asked again, with your 2 messages\./)).toHaveCount(1, { timeout: 40_000 })
    await expect.poll(() => read().length).toBe(3)
    expect(read()[2].match(/timeline taller|make it blue/g)).toEqual(['timeline taller', 'make it blue'])
    await shoot(page, '10-waited-asked-again')
  })
})

test('"stop" ends the running step at once and is answered', async () => {
  test.setTimeout(90_000)
  await conductor(async ({ page, say, read }) => {
    await say('Run the film test')
    await expect(page.locator('.easy-step-now:visible').first()).toContainText('npm run film-test', { timeout: 30_000 })
    await page.waitForTimeout(1000)
    const at = Date.now()
    await say('i sad stop')
    await expect(msg(page, 'Stopped what I was doing. I read your message now.')).toHaveCount(1, { timeout: 5000 })
    const stopped = Date.now() - at
    await expect(page.locator('.easy-step-now:visible')).toHaveCount(0)
    await expect(msg(page, 'Stopped. No agent is running')).toHaveCount(1, { timeout: 10_000 })
    console.log(`stopped after ${stopped} ms, answered after ${Date.now() - at} ms`)
    await expect(msg(page, 'Got it.')).toHaveCount(0)
    expect(read()[1]).toMatch(/npm run film-test[\s\S]*i sad stop$/)
    await shoot(page, '3-stop')
  })
})

test('some steps in: a silent request is made again, and the work it was for goes on', async () => {
  test.setTimeout(90_000)
  await conductor(async ({ page, say, read }) => {
    await say('Draw the chart')
    await expect.poll(() => read().length, { timeout: 30_000 }).toBe(1)
    await page.waitForTimeout(3000)
    await say('make it blue')
    await expect(msg(page, /Claude gave no answer for 2\d seconds, so I asked again, with your message\./)).toHaveCount(1, { timeout: 30_000 })
    await expect(msg(page, 'Blue it is. The chart goes on where it stood.')).toHaveCount(1, { timeout: 10_000 })
    expect(read()).toHaveLength(2)
    expect(read()[1]).toMatch(/Nobody stopped your work[\s\S]*go on with what you were doing[\s\S]*make it blue$/)
    await shoot(page, '4-work-goes-on')
  })
})

test('"stop" during a merge says that the merge may still finish; "stop #12" is an order', async () => {
  test.setTimeout(90_000)
  await conductor(async ({ page, say, read }) => {
    await say('Please merge it')
    await expect(page.locator('.easy-step-now:visible').first()).toBeVisible({ timeout: 30_000 })
    await say('stop #12')
    await page.waitForTimeout(3000)
    expect(read()).toHaveLength(1)
    await say('stop')
    await expect(msg(page, 'Stopped, but a step that had already begun may still finish. I read your message now.')).toHaveCount(1, { timeout: 10_000 })
    await expect(msg(page, 'Stopped. No agent is running')).toHaveCount(1, { timeout: 10_000 })
    expect(read()[1]).toMatch(/that is not known: conductor_merge_session #12\. Look before you say so\./)
    expect(read()[1]).not.toContain('Ended in the middle')
    await shoot(page, '5-stop-in-a-merge')
  })
})

// Re-check of 30259a54, R1: the answer to "stop" is silent too, and the person writes again.
test('a request made again after "stop" does not take the work up again', async () => {
  test.setTimeout(90_000)
  await conductor(async ({ page, say, read }) => {
    await say('Run the long film test')
    await expect(page.locator('.easy-step-now:visible').first()).toContainText('npm run film-test', { timeout: 30_000 })
    await say('stop')
    await expect(msg(page, 'Stopped what I was doing. I read your message now.')).toHaveCount(1, { timeout: 5000 })
    await expect.poll(() => read().length, { timeout: 10_000 }).toBe(2)
    await say('hello?')
    await expect(msg(page, 'Stopped. No agent is running')).toHaveCount(1, { timeout: 40_000 })
    expect(read()).toHaveLength(3)
    expect(read()[2]).toMatch(/the person stopped your work, and that stands[\s\S]*They said stop[\s\S]*hello\?$/)
    expect(read()[2].replace('Do not go on with the work', '')).not.toMatch(/Nobody stopped|go on with/)
    await shoot(page, '6-stop-stands')
  })
})

// R2: the Allow card of the stopped step goes, and nobody has said yes.
test('"stop" while a card waits for a yes: the card goes and the step never started', async () => {
  test.setTimeout(90_000)
  await conductor(async ({ page, say, read }) => {
    await say('Please deploy it')
    const allow = page.getByRole('button', { name: /^Allow/ }).filter({ visible: true })
    await expect(allow.first()).toBeVisible({ timeout: 30_000 })
    await shoot(page, '7-card-open')
    // Typed letter by letter: the first one used to be lost while a card was open.
    const box = page.locator('textarea.easy-input:visible').first()
    await box.click()
    await page.keyboard.type('stop', { delay: 40 })
    await expect(box).toHaveValue('stop')
    await box.press('Enter')
    await expect(allow).toHaveCount(0, { timeout: 5000 })
    await expect(msg(page, 'Stopped what I was doing. I read your message now.')).toHaveCount(1, { timeout: 5000 })
    await expect(msg(page, 'Stopped. No agent is running')).toHaveCount(1, { timeout: 10_000 })
    const said = read().filter((t) => !t.startsWith('CARD '))
    expect(said[1]).toMatch(/Never started: npm run deploy[\s\S]*It was taken back, and they did not say yes/)
    expect(read().filter((t) => t.startsWith('CARD ')).join()).not.toContain('"allow"')
    await shoot(page, '8-card-gone')
  })
})

// Re-check of 13fa36a4, 2: the run restarts on another account and its carry-on waits; the window still names the old run.
// The dot's Stop (the phone's is the same) goes to main, which the window does not hear of by itself. At 30 ms the
// carry-on is written and the new run still starts: it must never read it. At 700 ms it has: then it is cut.
for (const [by, ms] of [['menu', 0], ['dot', 0], ['dot', 30], ['dot', 700]] as const) test(`Stop while the run restarts (${by}, ${ms} ms): nothing carries on, and the stop stands`, async () => {
  test.setTimeout(90_000)
  await conductor(async ({ app, page, say, read }) => {
    await say('Run the film test')
    await expect(page.locator('.easy-step-now:visible').first()).toContainText('npm run film-test', { timeout: 30_000 })
    // Stop, as the menu and ⌘. send it, in the moment the restart begins.
    const chatId = await page.evaluate(async ([by, ms]) => {
      const ws = (await window.cove.storeTree()).flatMap((g) => g.workspaces).find((w) => w.path.endsWith('/lantern'))!
      const id = (await window.cove.conductorOverview()).find((c) => c.workspaceId === ws.id)!.mainChatId
      window.cove.onAccountsResume(() => setTimeout(() => (by === 'dot' ? void window.cove.dotStop(id) : window.dispatchEvent(new Event('cove:command-stop-agent'))), ms))
      return id
    }, [by, ms] as const)
    await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.getAllWindows()[0].webContents.send('accounts:resume', { chatId: id, text: 'CARRY ON with the timeline', quiet: true }), chatId)
    await page.waitForTimeout(6000)
    expect(read().filter((t) => t.includes('CARRY ON'))).toHaveLength(ms === 700 ? 1 : 0)
    // It does not look at work either.
    await expect(page.locator('.easy-stop:visible')).toHaveCount(0)
    const n = read().length
    await say('Make the timeline taller')
    await expect.poll(() => read().length, { timeout: 15_000 }).toBe(n + 1)
    await say('hello?')
    await expect.poll(() => read().length, { timeout: 40_000 }).toBe(n + 2)
    expect(read().at(-1)).toMatch(/the person stopped your work, and that stands/)
    expect(read().at(-1)).not.toMatch(/Nobody stopped|go on with|CARRY ON/)
  }, { FAKE_BOOT_MS: '250' })
})

// Last look at 46638ecd, 2: a refused sign-in under repair, and the switch to another agent.
for (const [what, by] of [['sign-in', 'dot'], ['sign-in', 'menu'], ['agent', 'dot']] as const) test(`Stop from the ${by} during a ${what} repair: nothing carries on`, async () => {
  test.setTimeout(90_000)
  await conductor(async ({ app, page, say, read }) => {
    await say('Run the film test')
    await expect(page.locator('.easy-step-now:visible').first()).toContainText('npm run film-test', { timeout: 30_000 })
    const chatId = await page.evaluate(async () => {
      const ws = (await window.cove.storeTree()).flatMap((g) => g.workspaces).find((w) => w.path.endsWith('/lantern'))!
      return (await window.cove.conductorOverview()).find((c) => c.workspaceId === ws.id)!.mainChatId
    })
    const tell = (ch: string, n: object): Promise<void> =>
      app.evaluate(({ BrowserWindow }, [ch, n]) => BrowserWindow.getAllWindows()[0].webContents.send(ch as string, n), [ch, { chatId, ...n }] as const)
    const stop = (): Promise<void> =>
      page.evaluate(([id, by]) => (by === 'dot' ? void window.cove.dotStop(id) : void window.dispatchEvent(new Event('cove:command-stop-agent'))), [chatId, by] as const)
    const account = { id: 'claude:login', who: 'e2e', name: 'e2e' }
    if (what === 'sign-in') {
      await tell('accounts:auth', { phase: 'checking', account, byWindow: true })
      await stop()
      await tell('accounts:auth', { phase: 'refreshed', account, byWindow: true, note: 'Signed in again', carryOn: { text: 'CARRY ON with it', quiet: true } })
    } else {
      await tell('accounts:limit', { provider: 'claude', account, until: null, window: null, again: 'CARRY ON with it', alternatives: [], agents: [], mode: 'auto', switchedTo: null, switchedToAgent: 'claude' })
      await stop()
    }
    await page.waitForTimeout(6000)
    expect(read().join()).not.toContain('CARRY ON')
    await expect(page.locator('.easy-stop:visible')).toHaveCount(0)
    await say('Make it without windows')
    await expect(msg(page, 'Every test now runs without windows')).toHaveCount(1, { timeout: 15_000 })
  })
})

// 3: ⌘↩ allows the open card over any other text; over "stop" it must not.
for (const [first, ms] of [['message', 0], ['message', 60], ['message', 400], ['stop', 0], ['"stop"', 0]] as const) test(`restart: ${first === 'message' ? `a message, then the dot's Stop ${ms} ms later` : first === 'stop' ? "the dot's Stop, then a message" : '"stop", then a message'}`, async () => {
  test.setTimeout(90_000)
  await conductor(async ({ app, page, say, read }) => {
    await say('Run the film test')
    await expect(page.locator('.easy-step-now:visible').first()).toContainText('npm run film-test', { timeout: 30_000 })
    const chatId = await page.evaluate(async ([first, ms]) => {
      const ws = (await window.cove.storeTree()).flatMap((g) => g.workspaces).find((w) => w.path.endsWith('/lantern'))!
      const id = (await window.cove.conductorOverview()).find((c) => c.workspaceId === ws.id)!.mainChatId
      const box = [...document.querySelectorAll('textarea.easy-input')].find((e) => (e as HTMLElement).offsetParent) as HTMLTextAreaElement
      const tick = (n = 0): Promise<unknown> => new Promise((r) => setTimeout(r, n))
      const type = async (text: string): Promise<void> => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, text)
        box.dispatchEvent(new Event('input', { bubbles: true }))
        await tick()
        box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      }
      window.cove.onAccountsResume(async () => {
        await tick()
        if (first === 'message') {
          await type('Make the timeline taller')
          await tick(ms as number)
          return void window.cove.dotStop(id)
        }
        if (first === 'stop') await window.cove.dotStop(id)
        else await type('stop')
        await tick()
        await type('Make the timeline taller')
      })
      return id
    }, [first, ms] as const)
    await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.getAllWindows()[0].webContents.send('accounts:resume', { chatId: id, text: 'CARRY ON with the film', quiet: true }), chatId)
    const stop = page.locator('.easy-stop:visible')
    const later = (): string => read().slice(1).join('\n')
    if (first === 'message') {
      // Taken back, and the chat says so once.
      await expect(msg(page, 'Not read, because you pressed Stop: "Make the timeline taller"')).toHaveCount(1, { timeout: 15_000 })
      await page.waitForTimeout(4000)
      await expect(msg(page, 'Not read,')).toHaveCount(1)
      await expect(stop).toHaveCount(0)
      await shoot(page, `taken-back-${ms}`)
      await say('Make the timeline taller')
    }
    // It runs, and there is a button to stop it.
    await expect.poll(later, { timeout: 15_000 }).toContain('Make the timeline taller')
    await expect(stop).toHaveCount(1)
    await page.waitForTimeout(4000)
    await expect(stop).toHaveCount(1)
    await expect(page.getByText(/^Working/).filter({ visible: true }).first()).toBeVisible()
    // 400 ms later the run was up, and had it already.
    if (ms !== 400) expect(later()).not.toContain('CARRY ON')
    if (first === '"stop"') expect(later()).toMatch(/(^|\n)stop(\n|$)/)
    if (first !== 'message') await shoot(page, first === 'stop' ? 'stop-then-message' : 'typed-stop-then-message')
    await stop.click()
    await expect(stop).toHaveCount(0, { timeout: 10_000 })
    await expect(page.getByText(/^Working/).filter({ visible: true })).toHaveCount(0, { timeout: 10_000 })
  }, { FAKE_BOOT_MS: '250' })
})

test('"stop" with ⌘↩ while a card waits: nothing is allowed, and it is a stop', async () => {
  test.setTimeout(90_000)
  await conductor(async ({ page, say, read }) => {
    await say('Please deploy it')
    const allow = page.getByRole('button', { name: /^Allow/ }).filter({ visible: true })
    await expect(allow.first()).toBeVisible({ timeout: 30_000 })
    const box = page.locator('textarea.easy-input:visible').first()
    await box.click()
    await page.keyboard.type('stop', { delay: 40 })
    await box.press('Meta+Enter')
    await expect(allow).toHaveCount(0, { timeout: 5000 })
    await expect(msg(page, 'Stopped. No agent is running')).toHaveCount(1, { timeout: 10_000 })
    expect(read().filter((t) => t.startsWith('CARD ')).join()).not.toContain('"allow"')
    expect(read().filter((t) => !t.startsWith('CARD '))[1]).toMatch(/Never started: npm run deploy/)
  })
})
