import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NO_KEYCHAIN } from './stand-in'

/**
 * Account switching on a usage limit, with a stand-in `claude` (COVE_E2E_CLAUDE_BIN, its
 * own HOME) that answers per account from a plan file read on every message:
 *   weekly  → "You've hit your weekly limit · resets Nov 30 at 9pm (Europe/Berlin)"
 *   5h      → "You've hit your 5-hour limit · resets 9:20pm (Europe/Berlin)"
 *   full    → answers, but its rate_limit_event says the 5-hour window is at 100%
 *   ok      → answers
 * Both limit lines come as the CLI does: a synthetic assistant message and a turn that
 * ends as a success. The chats are sent to the way the phone and the dot do (no window
 * shows them), the path Conductor workers and phone messages take.
 *
 * 2026-11-29: agents ended on these lines and nobody carried them on.
 */
const TOKEN_A = 'sk-ant-oat01-' + 'e2e'.repeat(12) + 'aaaaaa'
const TOKEN_B = 'sk-ant-oat01-' + 'e2e'.repeat(12) + 'bbbbbb'
const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) { console.log('Limit test'); process.exit(0) }
const tok = process.env.CLAUDE_CODE_OAUTH_TOKEN
const who = tok ? tok.slice(-6) : 'login'
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
// A conversation the stand-in keeps, as the CLI does in ~/.claude/projects: --resume picks
// it up whichever account runs it, so a reply can show it had the earlier context.
const ri = args.indexOf('--resume')
const resumed = ri >= 0 ? args[ri + 1] : null
const sid = resumed || 's-' + Math.random().toString(36).slice(2, 8)
const hist = require('path').join(require('path').dirname(process.env.FAKE_LOG), 'conv-' + sid + '.json')
out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-fable-5-2', tools: [] })
const LINES = {
  weekly: "You've hit your weekly limit · resets Nov 30 at 9pm (Europe/Berlin)",
  '5h': "You've hit your 5-hour limit · resets 9:20pm (Europe/Berlin)"
}
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
    if (!line.trim()) continue
    let msg; try { msg = JSON.parse(line) } catch { continue }
    if (msg.type !== 'user') continue
    const content = msg.message && msg.message.content
    const text = typeof content === 'string' ? content : (content || []).map((b) => b.text || '').join(' ')
    const plan = JSON.parse(fs.readFileSync(process.env.FAKE_PLAN, 'utf8'))[who] || 'ok'
    fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ who, text, resumed }) + '\\n')
    const said = fs.existsSync(hist) ? JSON.parse(fs.readFileSync(hist, 'utf8')) : []
    said.push(text)
    fs.writeFileSync(hist, JSON.stringify(said))
    if (LINES[plan]) {
      out({ type: 'assistant', message: { id: 'l' + Date.now(), role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: LINES[plan] }] } })
      out({ type: 'result', subtype: 'success', is_error: false, result: LINES[plan] })
      continue
    }
    if (plan === 'slow') {
      // A long turn: the card must read Working the whole time, not "stopped on a limit".
      setTimeout(() => {
        const reply = 'Done on ' + who + '. Picked up: ' + said[0].slice(0, 60)
        out({ type: 'assistant', message: { id: 'a' + Date.now(), role: 'assistant', model: 'claude-fable-5-2', content: [{ type: 'text', text: reply }] } })
        out({ type: 'result', subtype: 'success', is_error: false, result: reply })
      }, 6000)
      continue
    }
    if (plan === 'full') {
      const resetsAt = Math.floor(Date.now() / 1000) + 3 * 3600
      out({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning', unifiedWindows: { five_hour: { utilization: 1, resetsAt }, seven_day: { utilization: 0.4, resetsAt: resetsAt + 86400 } } } })
    }
    const reply = 'Done on ' + who + '. Picked up: ' + said[0].slice(0, 60)
    out({ type: 'assistant', message: { id: 'a' + Date.now(), role: 'assistant', model: 'claude-fable-5-2', content: [{ type: 'text', text: reply }] } })
    out({ type: 'result', subtype: 'success', is_error: false, result: reply })
  }
})
`

/** The other twelve agents beside the one cut off (the user's 2026-11-30 list). */
const OTHERS = [
  'iOS image viewer cannot close',
  'iOS Conductor scroll-down stuck',
  'Simulator shutdown without asking',
  'TestFlight 232 release',
  'iOS: dismiss agent question card',
  'Message box stops growing',
  'Sidebar pinned chats keep their icon',
  'Relay reconnect after sleep',
  'Board card images on iPad',
  'Release notes for 1.9.3-beta.27',
  'Usage popover bars',
  'Footer colours'
]

/** The carry-on Superagent sends a turn a limit cut off (shared/account-limits LIMIT_CARRY_ON). */
const CARRY_ON = /your last turn was cut off by a usage limit/

interface Rig {
  app: ElectronApplication
  page: Page
  data: string
  plan: (p: Record<string, string>) => void
  runs: () => { who: string; text: string; resumed: string | null }[]
  log: () => string
  ws: string
  done: () => Promise<void>
  /** Calls one of Main's own tools over HTTP, the way Claude Code calls them. */
  tool: (name: string, args: Record<string, unknown>) => Promise<string>
}

async function rig(plan: Record<string, string>): Promise<Rig> {
  const data = mkdtempSync(join(tmpdir(), 'cove-lim-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-lim-proj-'))
  const fake = mkdtempSync(join(tmpdir(), 'cove-lim-cli-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-lim-home-'))
  const runLog = join(fake, 'runs.log')
  const urlFile = join(data, 'mcp-url.txt')
  const planFile = join(fake, 'plan.json')
  writeFileSync(planFile, JSON.stringify(plan))
  writeFileSync(join(home, '.zshrc'), `export PATH="${fake}:$PATH"\n`)
  writeFileSync(join(home, '.bashrc'), `export PATH="${fake}:$PATH"\n`)
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  writeFileSync(join(proj, 'README.md'), '# e2e\n')
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const app = await electron.launch({
    args: [...NO_KEYCHAIN, join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_PROJECT: proj,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      COVE_E2E_MCP_URL_FILE: urlFile,
      FAKE_LOG: runLog,
      FAKE_PLAN: planFile,
      HOME: home,
      TZ: 'Europe/Berlin',
      NODE_ENV: 'production'
    }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate(() => {
    localStorage.setItem('cove.onboarded', '1')
    localStorage.setItem('cove.connectionsOffered', '1')
  })
  await page.reload()
  await page.waitForSelector('.sidebar', { timeout: 20_000 })
  await page.evaluate((t) => window.cove.accountsAddClaude('Second account', t), TOKEN_A)
  const ws = await page.evaluate(async (p) => {
    const list = await window.cove.dotProjects()
    return list.find((x) => x.path === p)?.id ?? list[0].id
  }, proj)
  return {
    app,
    page,
    data,
    ws,
    plan: (p) => writeFileSync(planFile, JSON.stringify(p)),
    runs: () =>
      existsSync(runLog)
        ? readFileSync(runLog, 'utf8')
            .trim()
            .split('\n')
            .filter(Boolean)
            .map((l) => JSON.parse(l))
        : [],
    log: () => {
      const f = join(data, 'agents.log')
      return existsSync(f) ? readFileSync(f, 'utf8') : ''
    },
    tool: async (name, args) => {
      const mainId = await page.evaluate((w) => window.cove.conductorMainId(w), ws)
      const url = readFileSync(urlFile, 'utf8').trim()
      const res = await fetch(`${url}?ws=${encodeURIComponent(ws)}&chat=${encodeURIComponent(mainId ?? '')}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
      })
      const text = await res.text()
      const json = text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)
      const msg = JSON.parse(json) as { result?: { content: { text?: string }[] }; error?: { message: string } }
      if (msg.error) throw new Error(msg.error.message)
      return msg.result!.content.map((c) => c.text ?? '').join('\n')
    },
    done: async () => {
      await app.close()
      for (const d of [data, proj, fake, home]) rmSync(d, { recursive: true, force: true })
    }
  }
}

const ask = (r: Rig, text: string, into?: string): Promise<string> =>
  r.page.evaluate(
    async ([ws, t, i]) => {
      const res = await window.cove.dotAsk(ws, t, i ?? undefined)
      if (!res.ok) throw new Error(res.error)
      return res.chatId
    },
    [r.ws, text, into ?? null] as const
  )

for (const [variant, says] of [
  ['weekly', 'hit its weekly limit until Nov 30, 9pm'],
  ['5h', 'hit its 5-hour limit until 9:20pm']
] as const) {
  test(`a turn ending on the ${variant} limit line moves the chat and carries on where it stopped, once`, async () => {
    const r = await rig({ login: variant, aaaaaa: 'ok' })
    try {
      const chatId = await ask(r, 'Rename the screenshots on my desktop')
      await expect
        .poll(() => r.runs().map((x) => x.who), { timeout: 40_000 })
        .toEqual(['login', 'aaaaaa'])
      // The same conversation resumes on the other account, told to carry on: not the brief again.
      expect(r.runs()[0].resumed).toBeNull()
      expect(r.runs()[1].resumed).toMatch(/^s-/)
      expect(r.runs()[1].text).toMatch(CARRY_ON)
      expect(r.runs()[1].text).not.toContain('Rename the screenshots')
      // …and it finishes, with its prior context.
      await expect
        .poll(() => r.page.evaluate((id) => window.cove.chatLoad(id), chatId).then((items) => JSON.stringify(items)), {
          timeout: 15_000
        })
        .toContain('Done on aaaaaa. Picked up: Rename the screenshots on my desktop')
      // The quiet notice names the account, the window and the reset.
      // "9:20pm" is today's until 9:20pm and tomorrow's ("Nov 30, 9:20pm") after it.
      const until = says.replace(/until (.*)$/, '')
      const at = says.match(/until (.*)$/)![1]
      expect(r.log()).toMatch(
        new RegExp(
          `Switched to Second account \\(Your Claude login ${until}until (\\w{3} \\d+, )?${at.replace(/^\w{3} \d+, /, '')}\\)`
        )
      )
      // The login is remembered as out until the time in the words.
      const f = JSON.parse(readFileSync(join(r.data, 'accounts.json'), 'utf8')) as {
        limits: Record<string, number>
      }
      expect(f.limits['claude:login']).toBeGreaterThan(Date.now())
      // Once: nothing more is sent.
      await r.page.waitForTimeout(3000)
      expect(r.runs()).toHaveLength(2)
    } finally {
      await r.done()
    }
  })
}

test('every account out: one line with the earliest reset, no loop; a typed "continue" is tried once; the Conductor’s move carries it on', async () => {
  const r = await rig({ login: 'weekly', aaaaaa: '5h' })
  try {
    const chatId = await ask(r, 'Ship the fix')
    await expect
      .poll(() => r.runs().map((x) => x.who), { timeout: 40_000 })
      .toEqual(['login', 'aaaaaa'])
    await expect
      .poll(() => (r.log().match(/limit-wait/g) ?? []).length, { timeout: 10_000 })
      .toBe(1)
    // No loop.
    await r.page.waitForTimeout(4000)
    expect(r.runs()).toHaveLength(2)
    // The person types "continue" with nowhere to move: tried, once (2026-12-18: credits bought
    // since would work). Refused again, it waits as before: no loop, no second notice.
    await ask(r, 'continue', chatId)
    await expect.poll(() => r.runs().length, { timeout: 15_000 }).toBe(3)
    await r.page.waitForTimeout(4000)
    expect(r.runs()).toHaveLength(3)
    expect(r.runs()[2]).toMatchObject({ who: 'aaaaaa', text: 'continue' })
    expect(r.log()).toContain('limit-try-anyway')
    expect((r.log().match(/limit-wait/g) ?? []).length).toBe(1)
    // A third account arrives; the Conductor (or the Account pill) moves the agent to the best one.
    await r.page.evaluate((t) => window.cove.accountsAddClaude('Third account', t), TOKEN_B)
    r.plan({ login: 'weekly', aaaaaa: '5h', bbbbbb: 'ok' })
    const moved = await r.page.evaluate((id) => window.cove.conductorSetAccount(id, 'best'), chatId)
    expect(moved.ok).toBe(true)
    expect(moved.account?.name).toBe('Third account')
    await expect
      .poll(() => r.runs().map((x) => x.who), { timeout: 30_000, message: r.log().slice(-3000) })
      .toEqual(['login', 'aaaaaa', 'aaaaaa', 'bbbbbb'])
    // The same conversation goes on there, told to carry on.
    expect(r.runs()[3].resumed).toBe(r.runs()[1].resumed)
    expect(r.runs()[3].text).toMatch(CARRY_ON)
  } finally {
    await r.done()
  }
})

test('"continue" on an account whose numbers show it full switches before sending', async () => {
  const r = await rig({ login: 'full', aaaaaa: 'ok' })
  try {
    const chatId = await ask(r, 'First step')
    await expect.poll(() => r.runs().map((x) => x.who), { timeout: 40_000 }).toEqual(['login'])
    // Let the turn end before the next message.
    await r.page.waitForTimeout(1500)
    await ask(r, 'continue', chatId)
    await expect
      .poll(() => r.runs().map((x) => x.who), { timeout: 30_000 })
      .toEqual(['login', 'aaaaaa'])
    expect(r.runs()[1].text).toContain('continue')
    expect(r.log()).toContain('limit-before-send')
  } finally {
    await r.done()
  }
})

test('Conductor: a worker cut off by a limit carries on by itself on the best account, with no question and Working on its card', async () => {
  test.setTimeout(120_000)
  const r = await rig({ login: 'weekly', aaaaaa: 'slow' })
  try {
    const { a } = await r.page.evaluate(async (ws) => {
      const a = await window.cove.chatCreate(ws)
      await window.cove.conductorEnable(ws, [a])
      return { a }
    }, r.ws)
    await r.page.getByTestId('sidebar-conductor-row').first().locator('.sidebar-conductor-name').click()
    await r.page.evaluate((id) => window.cove.conductorSend(id, 'Build the cards'), a)
    // The worker runs out on the login, moves and is told to carry on: the same
    // conversation, not the brief again.
    await expect
      .poll(() => r.runs().map((x) => x.who), { timeout: 40_000 })
      .toEqual(['login', 'aaaaaa'])
    expect(r.runs()[1].resumed).toBe(r.runs()[0].resumed ?? r.runs()[1].resumed)
    expect(r.runs()[1].resumed).toMatch(/^s-/)
    expect(r.runs()[1].text).toMatch(CARRY_ON)
    expect(r.runs()[1].text).not.toContain('Build the cards')
    // While it works on the other account, its card says Working: the old process exiting
    // after the swap must not make it read "stopped on a limit" (#181-#183, 2026-11-30).
    const session = (): Promise<{ status?: string; stalledOnLimit?: boolean } | undefined> =>
      r.page.evaluate(
        async ([ws, id]) => (await window.cove.conductorGet(ws))?.sessions.find((x) => x.chatId === id),
        [r.ws, a] as const
      )
    await r.page.waitForTimeout(1500)
    const mid = await session()
    expect(mid?.status).toBe('working')
    expect(mid?.stalledOnLimit).toBeFalsy()
    // Nothing to click anywhere: no "Continue on the best account", no limit bar.
    await expect(r.page.getByTestId('conductor-limit-continue')).toHaveCount(0)
    await expect(r.page.getByTestId('conductor-move-limited')).toHaveCount(0)
    await expect(r.page.getByTestId('conductor-limited-bar')).toHaveCount(0)
    await expect(r.page.getByTestId('agent-account-pill')).toHaveCount(0)
    await r.page.screenshot({ path: 'test-results/limit-conductor-carrying-on.png' })
    // It finishes, with the context it had before the cut.
    await expect
      .poll(() => r.page.evaluate((id) => window.cove.chatLoad(id), a).then((t) => String(t)), {
        timeout: 20_000
      })
      .toContain('Done on aaaaaa. Picked up: Build the cards')
    await expect.poll(async () => (await session())?.status, { timeout: 15_000 }).not.toBe('working')
    expect((await session())?.stalledOnLimit).toBeFalsy()
    // Once: nothing more is sent, and the keeper did not nudge on top.
    await r.page.waitForTimeout(12_000)
    expect(r.runs()).toHaveLength(2)
  } finally {
    await r.done()
  }
})

test('Conductor: with every account out it waits once, asks nothing, and carries on where it stopped once an account has room', async () => {
  test.setTimeout(120_000)
  const r = await rig({ login: 'weekly', aaaaaa: '5h' })
  try {
    // 13 agents: only the one cut off says anything about usage.
    const { a } = await r.page.evaluate(
      async ([ws, titles]) => {
        const a = await window.cove.chatCreate(ws)
        await window.cove.chatUpdate(a, { title: 'Fix the sidebar icons' })
        const others: string[] = []
        for (const t of titles) {
          const id = await window.cove.chatCreate(ws)
          await window.cove.chatUpdate(id, { title: t })
          others.push(id)
        }
        await window.cove.conductorEnable(ws, [a, ...others])
        return { a }
      },
      [r.ws, OTHERS] as const
    )
    await r.page.evaluate((id) => window.cove.conductorSend(id, 'Fix the sidebar icons'), a)
    // Both accounts run out: it waits for the reset, says so once, and does not loop.
    await expect
      .poll(() => r.runs().map((x) => x.who), { timeout: 40_000 })
      .toEqual(['login', 'aaaaaa'])
    await expect.poll(() => (r.log().match(/limit-wait/g) ?? []).length, { timeout: 10_000 }).toBe(1)
    await r.page.getByTestId('sidebar-conductor-row').first().locator('.sidebar-conductor-name').click()
    await expect(r.page.getByTestId('conductor-limit-continue')).toHaveCount(0)
    await expect(r.page.getByTestId('conductor-limited-bar')).toHaveCount(0)
    // The account is the Conductor's to pick: no card names one. Only the agent with nowhere
    // to go says so, in plain words, once.
    await expect(r.page.getByTestId('conductor-account-row')).toHaveCount(1, { timeout: 15_000 })
    if (process.env.SHOTS) {
      mkdirSync(process.env.SHOTS, { recursive: true })
      await r.page.getByTestId('conductor-account-row').scrollIntoViewIfNeeded()
      for (const theme of ['light', 'dark']) {
        await r.page.evaluate((d) => document.documentElement.setAttribute('data-theme', d), theme)
        await r.page.waitForTimeout(1200)
        const tag = process.env.SHOTS_TAG ?? 'after'
        await r.page.screenshot({ path: join(process.env.SHOTS, `desktop-${tag}-${theme}.png`) })
      }
    }
    await expect(r.page.getByTestId('conductor-account-row')).toHaveText(/^Out of usage until \S/)
    await expect(r.page.getByTestId('conductor-account-row')).toBeVisible()
    for (const name of ['Second account', 'Your Claude login', '@']) {
      await expect(r.page.locator('.cr').filter({ hasText: name })).toHaveCount(0)
    }
    // A third account arrives with room: the Conductor's own move takes it there and it
    // carries on, without anyone pressing anything.
    await r.page.evaluate((t) => window.cove.accountsAddClaude('campaigns@', t), TOKEN_B)
    r.plan({ login: 'weekly', aaaaaa: '5h', bbbbbb: 'ok' })
    // Main's own tool, as the prompt tells it to: no question, it moves and is sent on.
    const said = await r.tool('conductor_set_account', { chatId: a, account: 'best' })
    expect(said).toContain('campaigns@')
    expect(said).toContain('carries on where it stopped')
    await expect
      .poll(() => r.runs().map((x) => x.who).slice(-1)[0], { timeout: 30_000, message: r.log().slice(-3000) })
      .toBe('bbbbbb')
    expect(r.runs().slice(-1)[0].text).toMatch(CARRY_ON)
    await expect
      .poll(() => r.page.evaluate((id) => window.cove.chatLoad(id), a).then((t) => String(t)), {
        timeout: 20_000
      })
      .toContain('Done on bbbbbb. Picked up: Fix the sidebar icons')
  } finally {
    await r.done()
  }
})

test("Conductor: Main's conductor_set_account moves an agent mid-run without cutting its turn, and the next turn runs there with its context", async () => {
  test.setTimeout(120_000)
  const r = await rig({ login: 'slow', aaaaaa: 'ok' })
  try {
    const { a } = await r.page.evaluate(async (ws) => {
      const a = await window.cove.chatCreate(ws)
      await window.cove.conductorEnable(ws, [a])
      return { a }
    }, r.ws)
    await r.page.evaluate((id) => window.cove.conductorSend(id, 'Write the release notes'), a)
    await expect.poll(() => r.runs().map((x) => x.who), { timeout: 40_000 }).toEqual(['login'])
    // Mid-run: the tool moves it, but its turn is not cut.
    const said = await r.tool('conductor_set_account', { chatId: a, account: 'Second account' })
    expect(said).toContain('Second account')
    expect(said).toContain('finishes first')
    await expect
      .poll(() => r.page.evaluate((id) => window.cove.chatLoad(id), a).then((t) => String(t)), {
        timeout: 20_000
      })
      .toContain('Done on login. Picked up: Write the release notes')
    // It restarted on the new account at the end of the turn; the next message runs there,
    // in the same conversation.
    await expect.poll(() => r.log(), { timeout: 10_000 }).toMatch(/account changed at the end of its turn/)
    await r.page.evaluate((id) => window.cove.conductorSend(id, 'Add the date'), a)
    await expect
      .poll(() => r.runs().map((x) => x.who), { timeout: 30_000 })
      .toEqual(['login', 'aaaaaa'])
    expect(r.runs()[1].resumed).toBe(r.runs()[0].resumed ?? r.runs()[1].resumed)
    expect(r.runs()[1].resumed).toMatch(/^s-/)
    await expect
      .poll(() => r.page.evaluate((id) => window.cove.chatLoad(id), a).then((t) => String(t)), {
        timeout: 20_000
      })
      .toContain('Done on aaaaaa. Picked up: Write the release notes')
  } finally {
    await r.done()
  }
})
