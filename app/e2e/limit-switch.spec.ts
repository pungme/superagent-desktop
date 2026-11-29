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
out({ type: 'system', subtype: 'init', session_id: 's-shared', model: 'claude-fable-5-2', tools: [] })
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
    fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ who, text }) + '\\n')
    if (LINES[plan]) {
      out({ type: 'assistant', message: { id: 'l' + Date.now(), role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: LINES[plan] }] } })
      out({ type: 'result', subtype: 'success', is_error: false, result: LINES[plan] })
      continue
    }
    if (plan === 'full') {
      const resetsAt = Math.floor(Date.now() / 1000) + 3 * 3600
      out({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning', unifiedWindows: { five_hour: { utilization: 1, resetsAt }, seven_day: { utilization: 0.4, resetsAt: resetsAt + 86400 } } } })
    }
    out({ type: 'assistant', message: { id: 'a' + Date.now(), role: 'assistant', model: 'claude-fable-5-2', content: [{ type: 'text', text: 'Done on ' + who + '.' }] } })
    out({ type: 'result', subtype: 'success', is_error: false, result: 'Done on ' + who + '.' })
  }
})
`

interface Rig {
  app: ElectronApplication
  page: Page
  data: string
  plan: (p: Record<string, string>) => void
  runs: () => { who: string; text: string }[]
  log: () => string
  ws: string
  done: () => Promise<void>
}

async function rig(plan: Record<string, string>): Promise<Rig> {
  const data = mkdtempSync(join(tmpdir(), 'cove-lim-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-lim-proj-'))
  const fake = mkdtempSync(join(tmpdir(), 'cove-lim-cli-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-lim-home-'))
  const runLog = join(fake, 'runs.log')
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
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_PROJECT: proj,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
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
  test(`a turn ending on the ${variant} limit line moves the chat and sends the instruction again, once`, async () => {
    const r = await rig({ login: variant, aaaaaa: 'ok' })
    try {
      await ask(r, 'Rename the screenshots on my desktop')
      await expect
        .poll(() => r.runs().map((x) => x.who), { timeout: 40_000 })
        .toEqual(['login', 'aaaaaa'])
      expect(r.runs()[1].text).toContain('Rename the screenshots on my desktop')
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

test('every account out: one line with the earliest reset, no loop; a "continue" does not ask again; the Conductor’s move carries it on', async () => {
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
    // The person says "continue" on an account that is out: nothing goes to it.
    await ask(r, 'continue', chatId)
    await r.page.waitForTimeout(4000)
    expect(r.runs()).toHaveLength(2)
    expect(r.log()).toContain('limit-before-send')
    expect((r.log().match(/limit-wait/g) ?? []).length).toBe(1)
    // A third account arrives; the Conductor (or the Account pill) moves the agent to the best one.
    await r.page.evaluate((t) => window.cove.accountsAddClaude('Third account', t), TOKEN_B)
    r.plan({ login: 'weekly', aaaaaa: '5h', bbbbbb: 'ok' })
    const moved = await r.page.evaluate((id) => window.cove.conductorSetAccount(id, 'best'), chatId)
    expect(moved.ok).toBe(true)
    expect(moved.account?.name).toBe('Third account')
    await expect
      .poll(() => r.runs().map((x) => x.who), { timeout: 30_000, message: r.log().slice(-3000) })
      .toEqual(['login', 'aaaaaa', 'bbbbbb'])
    expect(r.runs()[2].text).toContain('continue')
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

test('Conductor: a worker on a full account moves by itself; a stuck one shows it, and "Move all to…" carries it on', async () => {
  test.setTimeout(120_000)
  const r = await rig({ login: 'weekly', aaaaaa: 'ok' })
  try {
    const { a, b } = await r.page.evaluate(async (ws) => {
      const a = await window.cove.chatCreate(ws)
      const b = await window.cove.chatCreate(ws)
      await window.cove.conductorEnable(ws, [a, b])
      return { a, b }
    }, r.ws)
    // Automatic: the worker runs out on the login, moves and is sent its instruction again.
    await r.page.evaluate((id) => window.cove.conductorSend(id, 'Build the cards'), a)
    await expect
      .poll(() => r.runs().map((x) => x.who), { timeout: 40_000 })
      .toEqual(['login', 'aaaaaa'])
    expect(r.runs()[1].text).toContain('Build the cards')

    // "Ask" mode: the next one stops on the line, and the Conductor view says so.
    await r.page.evaluate(async () => {
      await window.cove.accountsSetMode('ask')
    })
    // b starts fresh; with the login out it would start on the second account, so the
    // login is made free again for this run.
    r.plan({ login: 'weekly', aaaaaa: '5h' })
    await r.page.evaluate((id) => window.cove.conductorSend(id, 'Fix the sidebar icons'), b)
    await expect.poll(() => r.runs().length, { timeout: 40_000 }).toBe(3)
    await r.page.evaluate((t) => window.cove.accountsAddClaude('campaigns@', t), TOKEN_B)
    r.plan({ login: 'weekly', aaaaaa: '5h', bbbbbb: 'ok' })
    await r.page.getByTestId('sidebar-conductor-row').first().click()
    const bar = r.page.getByTestId('conductor-limited-bar')
    await expect(bar).toBeVisible({ timeout: 15_000 })
    await expect(r.page.getByTestId('conductor-limit-continue')).toBeVisible()
    // No account control on the cards: agents follow Main, a limit moves them by itself.
    await expect(r.page.getByTestId('agent-account-pill')).toHaveCount(0)
    await r.page.screenshot({ path: 'test-results/limit-conductor-stuck.png' })
    await expect(r.page.getByTestId('conductor-move-limited')).toContainText('best account')
    await r.page.getByTestId('conductor-move-limited').click()
    await expect
      .poll(
        () =>
          r
            .runs()
            .map((x) => x.who)
            .slice(-1)[0],
        { timeout: 30_000 }
      )
      .toBe('bbbbbb')
    expect(r.runs().slice(-1)[0].text).toContain('Fix the sidebar icons')
    await expect(bar).toHaveCount(0, { timeout: 15_000 })
    await r.page.screenshot({ path: 'test-results/limit-conductor-moved.png' })
  } finally {
    await r.done()
  }
})
