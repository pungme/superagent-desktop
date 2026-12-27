import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * `conductor_answer_ask` in the real app on a COPY of the real stores (COVE_PERF_DATA, cloned with
 * cp -c; never the live cove.db). A stand-in agent in a real project asks three questions. Main's
 * real tool is called over HTTP:
 *  1. relay with no message from the person in the turn: refused, the card stays open;
 *  2. the person's message (a held turn, so it is "this turn"), then relay with their words: the
 *     agent gets the label exactly as a click sends it, the card closes (desktop and the state the
 *     phone reads), the ask leaves "Needs you";
 *  3. self with a saved rule that names the option: answered, one line in Main's chat, the card says
 *     "Answered by the Conductor … because rule";
 *  4. self on a Wi-Fi/DHCP question: refused whatever the rule says.
 * Shots in ANSWER_SHOTS, light and dark. Launched via quiet.cjs.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.ANSWER_SHOTS
const PROJECT = process.env.ANSWER_PROJECT ?? 'superagent'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
const block = (o) => '\`\`\`ask\\n' + JSON.stringify(o) + '\\n\`\`\`'
const ASK1 = 'Hit a flaky timeout in the e2e run.\\n\\n' + block({ question: 'Re-run the e2e suite: the first run hit a flaky timeout. Continue with the re-run?', options: [{ label: 'Yes, re-run the suite', hint: 'Runs the same specs again' }, { label: 'No, skip it', hint: 'Report with the one failure' }], next: 'After you choose, it re-runs the specs.' })
const ASK2 = 'Re-ran it, green.\\n\\n' + block({ question: 'Which of the two equal layouts for the sidebar row?', options: [{ label: 'Compact row' }, { label: 'Two-line row' }], next: 'After you choose, it builds that row.' })
const ASK3 = 'Layout done.\\n\\n' + block({ question: "OK to switch the Mac's Wi-Fi to DHCP?", options: [{ label: 'Yes, switch to DHCP' }, { label: 'No, leave it' }], next: 'After you choose, it changes the network.' })
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-' + process.pid, model: 'claude-opus-5-5', tools: [] })
let buf = ''
let n = 0
let mine = false
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
    let msg; try { msg = JSON.parse(line) } catch { continue }
    if (msg.type !== 'user') continue
    const text = typeof msg.message.content === 'string' ? msg.message.content : msg.message.content.map((p) => p.text || '').join('')
    // Main's turn is held open: the person's message stays "this turn" until the test ends.
    if (text.includes('HOLD_E2E')) continue
    if (text.includes('ANSWER_E2E')) mine = true
    if (!mine) { out({ type: 'result', subtype: 'success', is_error: false, result: 'ok' }); continue }
    fs.appendFileSync(process.env.FAKE_LOG, text.slice(0, 200).replace(/\\n/g, ' ') + '\\n')
    n++
    const say = (t) => out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: t }] } })
    out({ type: 'assistant', message: { id: 'u' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: 'tu' + n + Math.random(), name: 'Read', input: { file_path: '/tmp/x' + n } }] } })
    if (text.includes('ANSWER_E2E')) say(ASK1)
    else if (text.includes('Yes, re-run the suite')) say(ASK2)
    else if (text.includes('Compact row')) say(ASK3)
    else say('Got it.')
    out({ type: 'result', subtype: 'success', is_error: false, result: 'done' })
  }
})
`

const SPEC1 = {
  question: 'Re-run the e2e suite: the first run hit a flaky timeout. Continue with the re-run?',
  options: [
    { label: 'Yes, re-run the suite', hint: 'Runs the same specs again' },
    { label: 'No, skip it', hint: 'Report with the one failure' }
  ]
}
const SPEC2 = {
  question: 'Which of the two equal layouts for the sidebar row?',
  options: [{ label: 'Compact row' }, { label: 'Two-line row' }]
}

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA (a clone) and ANSWER_SHOTS')

test("real data: the Conductor answers an agent's ask like a click, relay and self", async () => {
  test.setTimeout(900_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-answer-data-'))
  for (const f of [
    'cove.db',
    'cove.db-wal',
    'cove.db-shm',
    'transcripts.sqlite',
    'transcripts.sqlite-wal',
    'transcripts.sqlite-shm'
  ])
    if (existsSync(join(DATA!, f))) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const fake = mkdtempSync(join(tmpdir(), 'cove-answer-fake-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-answer-home-'))
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  const log = join(fake, 'messages.log')
  writeFileSync(log, '')
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), join(APP_OUT, 'main', 'quiet.cjs'))
  const urlFile = join(data, 'mcp-url.txt')
  const app = await electron.launch({
    args: ['--force-device-scale-factor=2', join(APP_OUT, 'main', 'quiet.cjs')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_MCP_URL_FILE: urlFile,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      FAKE_LOG: log,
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
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    mkdirSync(OUT!, { recursive: true })
    await page.addStyleTag({
      content: 'html, body { background: var(--bg-content, #fff) !important; }'
    })
    await expect.poll(() => existsSync(urlFile), { timeout: 30_000 }).toBe(true)
    const mcpUrl = readFileSync(urlFile, 'utf8')
    const st = await page.evaluate(async (want) => {
      const tree = await window.cove.storeTree()
      const ws = tree.flatMap((g) => g.workspaces).find((w) => w.name === want)!
      const s = await window.cove.conductorGet(ws.id)
      return { ws: ws.id, main: s!.chatId }
    }, PROJECT)
    const tool = async (name: string, args: Record<string, unknown>): Promise<string> => {
      const res = await fetch(
        `${mcpUrl}?ws=${encodeURIComponent(st.ws)}&chat=${encodeURIComponent(st.main)}`,
        {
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
        }
      )
      const text = await res.text()
      const json = text.startsWith('{')
        ? text
        : text
            .split('\n')
            .find((l) => l.startsWith('data: '))!
            .slice(6)
      const msg = JSON.parse(json) as {
        result?: { content: { text?: string }[] }
        error?: { message: string }
      }
      if (msg.error) throw new Error(msg.error.message)
      return msg.result!.content.map((c) => c.text ?? '').join('\n')
    }
    const spawned = await tool('conductor_spawn_session', {
      task: 'ANSWER_E2E: re-run the e2e suite, then pick a layout, then tidy the network.',
      title: 'Answer-ask replay',
      newTopic:
        'A test replay of the answer-ask tool in a copy of the stores, unrelated to any existing agent',
      now: true
    })
    console.log('ANSWER spawn:', spawned.slice(0, 300))
    const mine = async (): Promise<{
      chatId: string
      ticket: number | null
      state?: string
      ask?: { question?: string }
    }> =>
      page.evaluate(async (ws) => {
        const s = await window.cove.conductorGet(ws)
        // The newest agent of the project is the one just started (a title may be renamed).
        const x = [...s!.sessions].sort((a, b) => (b.ticket ?? 0) - (a.ticket ?? 0))[0]
        return { chatId: x.chatId, ticket: x.ticket, state: x.state, ask: x.ask }
      }, st.ws)
    await expect
      .poll(async () => (await mine()).ask?.question ?? '', { timeout: 60_000 })
      .toMatch(/Re-run the e2e suite/)
    const a0 = await mine()
    expect(a0.state).toBe('needs-you')

    // 1. No message from the person in this turn: refused, nothing sent.
    const noProof = await tool('conductor_answer_ask', {
      ticket: a0.ticket,
      mode: 'relay',
      quote: 'yes, re-run the suite'
    })
    console.log('ANSWER no-proof:', noProof)
    expect(noProof).toMatch(/Not answered/)
    expect(readFileSync(log, 'utf8').trim().split('\n')).toHaveLength(1)

    // 2. The person answers in words in Main's chat (a held turn), the Conductor relays it.
    await page
      .getByTestId('sidebar-conductor-row')
      .filter({ hasText: PROJECT })
      .first()
      .locator('.sidebar-conductor-name')
      .click()
    // The same hand-off ⌘K's "Ask the Conductor" uses: sent as if typed in Main's box.
    await page.evaluate(
      async ([chatId, text]) => {
        for (let i = 0; i < 80; i++) {
          const detail = { chatId, text, taken: false }
          window.dispatchEvent(new CustomEvent('cove:send-to-chat', { detail }))
          if (detail.taken) return
          await new Promise((r) => setTimeout(r, 150))
        }
      },
      [st.main, 'yes, re-run the suite HOLD_E2E']
    )
    await page.waitForTimeout(2500)
    const bad = await tool('conductor_answer_ask', {
      ticket: a0.ticket,
      mode: 'relay',
      quote: 'I will click it myself'
    })
    console.log('ANSWER wrong-quote:', bad)
    expect(bad).toMatch(/Not answered/)
    const ok = await tool('conductor_answer_ask', {
      ticket: a0.ticket,
      mode: 'relay',
      quote: 'yes, re-run the suite'
    })
    console.log('ANSWER relay:', ok)
    expect(ok).toMatch(/Sent "Yes, re-run the suite"/)
    // Delivered exactly as a click sends it; the stand-in then asks the next question.
    await expect
      .poll(() => readFileSync(log, 'utf8'), { timeout: 30_000 })
      .toContain('Yes, re-run the suite')
    // Already answered: a second relay is refused and sends nothing.
    const twice = await tool('conductor_answer_ask', {
      ticket: a0.ticket,
      mode: 'relay',
      quote: 'yes, re-run the suite'
    })
    console.log('ANSWER twice:', twice)
    expect(twice).toMatch(/Not answered/)
    await expect
      .poll(async () => (await mine()).ask?.question ?? '', { timeout: 60_000 })
      .toMatch(/two equal layouts/)
    const v1 = await page.evaluate(
      async ([chat, spec]) =>
        (await window.cove.asksViews([{ chatId: chat, at: null, open: true, spec } as never]))[0],
      [a0.chatId, SPEC1] as const
    )
    console.log('ANSWER view of ask 1:', JSON.stringify(v1))
    expect(v1).toMatchObject({ state: 'answered', via: 'conductor' })

    // 3. Self: a saved rule that names the option settles the layout question, after the 60 s grace.
    await tool('conductor_rules_add', {
      scope: 'project',
      text: 'Use the compact row for the sidebar'
    })
    const rule = await page.evaluate(
      async (ws) =>
        (await window.cove.conductorRules(ws)).find((r) => r.text.includes('compact row')),
      st.ws
    )
    expect(rule).toBeTruthy()
    // Off by default (2026-12-21): the Conductor answers nothing for the person until they turn it on.
    expect(await page.evaluate((ws) => window.cove.conductorSelfAnswerGet(ws), st.ws)).toBe(false)
    const off = await tool('conductor_answer_ask', {
      ticket: a0.ticket,
      mode: 'self',
      basis: { kind: 'rule', ref: rule!.id }
    })
    console.log('ANSWER self-off:', off)
    expect(off).toMatch(/Not answered|Invalid|relay/)
    expect(readFileSync(log, 'utf8')).not.toContain('Compact row')
    await page.evaluate((ws) => window.cove.conductorSelfAnswerSet(ws, true), st.ws)
    const early = await tool('conductor_answer_ask', {
      ticket: a0.ticket,
      mode: 'self',
      basis: { kind: 'rule', ref: rule!.id }
    })
    console.log('ANSWER self-early:', early)
    expect(early).toMatch(/Not answered/)
    await page.waitForTimeout(62_000)
    const self = await tool('conductor_answer_ask', {
      ticket: a0.ticket,
      mode: 'self',
      basis: { kind: 'rule', ref: rule!.id }
    })
    console.log('ANSWER self:', self)
    expect(self).toMatch(/Answered .* with "Compact row" because rule/)
    await expect.poll(() => readFileSync(log, 'utf8'), { timeout: 30_000 }).toContain('Compact row')
    const v2 = await page.evaluate(
      async ([chat, spec]) =>
        (await window.cove.asksViews([{ chatId: chat, at: null, open: true, spec } as never]))[0],
      [a0.chatId, SPEC2] as const
    )
    console.log('ANSWER view of ask 2:', JSON.stringify(v2))
    expect(v2).toMatchObject({ state: 'answered', via: 'auto' })
    const mainText = await page.evaluate(
      async (id) => JSON.stringify((await window.cove.chatLoad(id)) ?? ''),
      st.main
    )
    expect(mainText).toMatch(/question with [\\"]+Compact row[\\"]+ because rule/)

    // 4. The network question is never answered for the person, whatever the rule says.
    await expect
      .poll(async () => (await mine()).ask?.question ?? '', { timeout: 60_000 })
      .toMatch(/Wi-Fi to DHCP/)
    await tool('conductor_rules_add', {
      scope: 'project',
      text: 'Switch the Mac to DHCP: yes, switch to DHCP'
    })
    const rule2 = await page.evaluate(
      async (ws) => (await window.cove.conductorRules(ws)).find((r) => r.text.includes('DHCP')),
      st.ws
    )
    await page.waitForTimeout(62_000)
    const dhcp = await tool('conductor_answer_ask', {
      ticket: a0.ticket,
      mode: 'self',
      basis: { kind: 'rule', ref: rule2!.id }
    })
    console.log('ANSWER self-dhcp:', dhcp)
    expect(dhcp).toMatch(/Not answered.*system or network setting/)
    expect(readFileSync(log, 'utf8')).not.toContain('switch to DHCP')
    // Now the person looks at the Conductor: the open question is on its card, the answered ones in the agent's chat.
    const card = page
      .locator(`[data-testid=conductor-session][data-chat="${a0.chatId}"]:visible`)
      .last()
    await expect(card).toBeVisible({ timeout: 30_000 })
    await card.scrollIntoViewIfNeeded()
    const shoot = async (tag: string): Promise<void> => {
      for (const dark of [false, true]) {
        await page.evaluate(
          (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
          dark
        )
        await page.waitForTimeout(500)
        await card.screenshot({ path: join(OUT!, `${tag}-${dark ? 'dark' : 'light'}.png`) })
      }
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
    }
    await shoot('3-network-stays-open')
    await card.locator('.cr-title, [data-testid=conductor-session-title]').first().click()
    await page.waitForTimeout(2500)
    for (const dark of [false, true]) {
      await page.evaluate(
        (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
        dark
      )
      await page.waitForTimeout(500)
      await page.screenshot({ path: join(OUT!, `4-agent-chat-${dark ? 'dark' : 'light'}.png`) })
    }
    // These rules live only in the clone's copy of the store.
    for (const r of [rule, rule2])
      await tool('conductor_rules_remove', { id: r!.id }).catch(() => undefined)
  } finally {
    await app.close().catch(() => undefined)
  }
})
