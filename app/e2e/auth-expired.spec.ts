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
 * A sign-in that expired (2026-12-03): the person asked "show me how it looks like first" and got
 * the CLI's raw "Failed to authenticate: this login reached its time limit and cannot be renewed…",
 * "Claude ended the turn without a response", then silence. A stand-in `claude` (its own HOME,
 * COVE_E2E_CLAUDE_BIN) answers per account from a plan file read on every message:
 *   expired → that exact error, on stderr and as the failed result, as the CLI does
 *   ok      → answers
 * and its `auth login` serves a sign-in page of its own; Allow there makes the login `ok`.
 * Nothing real is touched: no ~/.claude, no Keychain, no claude.ai. SHOTS=<dir> saves pictures.
 */
const SCREENSHOT =
  'Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` to sign in again, or use `claude setup-token` and set CLAUDE_CODE_OAUTH_TOKEN for unattended jobs'
const TOKEN_A = 'sk-ant-oat01-' + 'e2e'.repeat(12) + 'aaaaaa'
const SHOTS = process.env.SHOTS || ''

const FAKE = `#!${process.execPath}
const fs = require('fs'), http = require('http'), { execFileSync } = require('child_process')
const args = process.argv.slice(2)
const [cmd, sub] = args
const planFile = process.env.FAKE_PLAN
const plan = () => JSON.parse(fs.readFileSync(planFile, 'utf8'))
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'campaigns@songpush.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'auth' && sub === 'login') {
  const srv = http.createServer((req, res) => {
    if (req.url.startsWith('/authorize')) {
      res.setHeader('content-type', 'text/html')
      res.end('<!doctype html><title>Sign in to Claude</title><body style="font:15px system-ui;padding:40px"><h1>Sign in</h1><p>campaigns@songpush.com</p><a id="allow" href="/callback?code=1&state=s">Allow</a></body>')
      return
    }
    if (req.url.startsWith('/callback')) {
      fs.writeFileSync(planFile, JSON.stringify({ ...plan(), login: 'ok' }))
      res.end('Signed in. You can close this window.')
      srv.close(); setTimeout(() => process.exit(0), 50)
    }
  })
  srv.listen(0, '127.0.0.1', () => {
    execFileSync(process.env.BROWSER, ['http://127.0.0.1:' + srv.address().port + '/authorize?redirect_uri=http%3A%2F%2Flocalhost%2Fcallback'])
  })
  return
}
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) { console.log('Auth test'); process.exit(0) }
const tok = process.env.CLAUDE_CODE_OAUTH_TOKEN
const who = tok ? tok.slice(-6) : 'login'
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
const ri = args.indexOf('--resume')
const resumed = ri >= 0 ? args[ri + 1] : null
const sid = resumed || 's-' + Math.random().toString(36).slice(2, 8)
out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-fable-5-2', tools: [] })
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
    let p = plan()[who] || 'ok'
    // Expired for this process's first try only: the next process finds the renewed login.
    if (p === 'expired-once') {
      const mark = planFile + '.' + who + '.once'
      p = fs.existsSync(mark) ? 'ok' : 'expired'
      fs.writeFileSync(mark, '1')
    }
    fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ who, text, resumed, plan: p }) + '\\n')
    if (p === 'expired') {
      process.stderr.write(${JSON.stringify(SCREENSHOT)} + '\\n')
      out({ type: 'result', subtype: 'success', is_error: true, result: ${JSON.stringify(SCREENSHOT)} })
      continue
    }
    const reply = 'Here is how it looks, from ' + who + '. You asked: ' + text.slice(0, 60)
    out({ type: 'assistant', message: { id: 'a' + Date.now(), role: 'assistant', model: 'claude-fable-5-2', content: [{ type: 'text', text: reply }] } })
    out({ type: 'result', subtype: 'success', is_error: false, result: reply })
  }
})
`

interface Rig {
  app: ElectronApplication
  page: Page
  data: string
  ws: string
  plan: (p: Record<string, string>) => void
  fresh: (ok: boolean) => void
  runs: () => { who: string; text: string; resumed: string | null; plan: string }[]
  log: () => string
  done: () => Promise<void>
}

async function rig(plan: Record<string, string>, opts: { token?: boolean } = {}): Promise<Rig> {
  const data = mkdtempSync(join(tmpdir(), 'cove-auth-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-auth-proj-'))
  const fake = mkdtempSync(join(tmpdir(), 'cove-auth-cli-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-auth-home-'))
  const runLog = join(fake, 'runs.log')
  const planFile = join(fake, 'plan.json')
  const freshFile = join(fake, 'fresh.txt')
  writeFileSync(planFile, JSON.stringify(plan))
  writeFileSync(freshFile, 'no')
  writeFileSync(join(home, '.zshrc'), `export PATH="${fake}:$PATH"\n`)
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
      COVE_E2E_AUTH_FRESH: freshFile,
      FAKE_LOG: runLog,
      FAKE_PLAN: planFile,
      HOME: home,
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
  if (opts.token) await page.evaluate((t) => window.cove.accountsAddClaude('Second account', t), TOKEN_A)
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
    fresh: (ok) => writeFileSync(freshFile, ok ? 'ok' : 'no'),
    runs: () =>
      existsSync(runLog)
        ? readFileSync(runLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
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

const ask = (r: Rig, text: string): Promise<string> =>
  r.page.evaluate(
    async ([ws, t]) => {
      const res = await window.cove.dotAsk(ws, t)
      if (!res.ok) throw new Error(res.error)
      return res.chatId
    },
    [r.ws, text] as const
  )

const chatText = (r: Rig, id: string): Promise<string> =>
  r.page.evaluate((c) => window.cove.chatLoad(c), id).then((t) => JSON.stringify(t))

async function shot(r: Rig, name: string): Promise<void> {
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  for (const t of ['light', 'dark'] as const) {
    await r.app.evaluate(({ nativeTheme }, theme) => {
      nativeTheme.themeSource = theme
    }, t)
    // The app's own theme is an attribute on the page; the system one drives the media queries.
    await r.page.evaluate((theme) => document.documentElement.setAttribute('data-theme', theme), t)
    await r.page.waitForTimeout(400)
    await r.page.screenshot({ path: join(SHOTS, `${name}-${t}.png`) })
  }
  await r.app.evaluate(({ nativeTheme }) => {
    nativeTheme.themeSource = 'system'
  })
}

test('an expired login moves the chat to another signed-in account and carries on, with no raw error', async () => {
  test.setTimeout(90_000)
  const r = await rig({ login: 'expired', aaaaaa: 'ok' }, { token: true })
  try {
    const chatId = await ask(r, 'show me how it looks like first')
    await expect.poll(() => r.runs().map((x) => x.who), { timeout: 40_000 }).toEqual(['login', 'aaaaaa'])
    await expect
      .poll(() => chatText(r, chatId), { timeout: 15_000 })
      .toContain('Here is how it looks, from aaaaaa')
    expect(r.log()).toMatch(/auth-recovered .*how=moved to=claude:/)
    const f = JSON.parse(readFileSync(join(r.data, 'accounts.json'), 'utf8')) as {
      auth: Record<string, string>
    }
    expect(f.auth['claude:login']).toMatch(/^Failed to authenticate/)
    // Once: nothing more is sent.
    await r.page.waitForTimeout(4000)
    expect(r.runs()).toHaveLength(2)
  } finally {
    await r.done()
  }
})

test('a login renewed elsewhere is tried again on the same account, once', async () => {
  test.setTimeout(90_000)
  const r = await rig({ login: 'expired-once' })
  try {
    // Another process renewed the login: the next process reads it and works.
    r.fresh(true)
    const chatId = await ask(r, 'show me how it looks like first')
    await expect
      .poll(() => chatText(r, chatId), { timeout: 20_000 })
      .toContain('Here is how it looks, from login')
    expect(r.runs().map((x) => x.who)).toEqual(['login', 'login'])
    expect(r.log()).toMatch(/auth-recovered .*how=renewed/)
  } finally {
    await r.done()
  }
})

test('nothing works: the agent asks for a sign-in everywhere, and signing in sends the message again', async () => {
  test.setTimeout(150_000)
  const r = await rig({ login: 'expired' })
  try {
    const { a, main } = await r.page.evaluate(async (ws) => {
      const a = await window.cove.chatCreate(ws)
      await window.cove.conductorEnable(ws, [a])
      return { a, main: await window.cove.conductorMainId(ws) }
    }, r.ws)
    await r.page.getByTestId('sidebar-conductor-row').first().locator('.sidebar-conductor-name').click()
    await r.page.evaluate((id) => window.cove.conductorSend(id, 'show me how it looks like first'), a)
    // Main runs on the same expired login too once it is told: both wait on the one sign-in.
    await expect.poll(() => r.runs().length, { timeout: 30_000 }).toBeGreaterThanOrEqual(1)
    const session = (): Promise<
      | {
          state?: string
          stateWhy?: string
          signIn?: { who: string }
          ask?: { question?: string; options: { label: string }[] }
        }
      | undefined
    > =>
      r.page.evaluate(
        async ([ws, id]) => (await window.cove.conductorGet(ws))?.sessions.find((x) => x.chatId === id),
        [r.ws, a] as const
      )
    // Its card: Needs you · sign in, with the button. The phone gets the same ask.
    await expect.poll(async () => (await session())?.state, { timeout: 20_000 }).toBe('needs-you')
    const s = await session()
    expect(s?.stateWhy).toBe('sign in')
    expect(s?.signIn?.who).toBe('campaigns@songpush.com')
    expect(s?.ask?.question).toBe("campaigns@songpush.com's sign-in expired. Sign in again to continue.")
    expect(s?.ask?.options.map((o) => o.label)).toEqual(['Sign in'])
    const card = r.page.getByTestId('sign-in-ask')
    await expect(card).toBeVisible({ timeout: 15_000 })
    await expect(card).toContainText("campaigns@songpush.com's sign-in expired")
    // Main was told, so it tells the person.
    await expect
      .poll(() => chatText(r, main!), { timeout: 20_000 })
      .toContain("sign-in expired and no other signed-in account could take it")
    // Settings would say so too: the account is marked.
    const f = JSON.parse(readFileSync(join(r.data, 'accounts.json'), 'utf8')) as {
      auth: Record<string, string>
    }
    expect(f.auth['claude:login']).toMatch(/^Failed to authenticate/)
    // The agent's own chat: the card in place of the raw error. Never the CLI's words.
    await card.scrollIntoViewIfNeeded()
    await shot(r, 'auth-conductor-card')
    await r.page.locator('.cr-open').first().click()
    const inChat = r.page.getByTestId('agent-docked-chat').getByTestId('sign-in-card')
    await expect(inChat).toBeVisible({ timeout: 15_000 })
    await expect(inChat).toContainText("campaigns@songpush.com's sign-in expired. Sign in again to continue.")
    await expect(r.page.getByText('ended the turn without a response')).toHaveCount(0)
    await expect(r.page.getByText('Run `claude auth login`')).toHaveCount(0)
    await shot(r, 'auth-chat-card')
    // One click: the app's own sign-in window. Allow there; the message goes again by itself.
    const before = new Set(r.app.windows())
    await inChat.getByTestId('sign-in-card-button').click()
    let signin: Page | undefined
    await expect
      .poll(
        () => {
          signin = r.app.windows().find((p) => !before.has(p) && /^http:\/\/127\.0\.0\.1:\d+\//.test(p.url()))
          return !!signin
        },
        { timeout: 20_000 }
      )
      .toBe(true)
    await signin!.waitForLoadState('domcontentloaded')
    await signin!.click('#allow')
    await expect
      .poll(() => chatText(r, a), { timeout: 30_000 })
      .toContain('Here is how it looks, from login')
    // Before the sign-in every run was refused; after it, each waiting chat ran once, on the login.
    const runs = r.runs()
    const firstOk = runs.findIndex((x) => x.plan === 'ok')
    expect(runs.slice(0, firstOk).every((x) => x.plan === 'expired')).toBe(true)
    expect(runs.slice(firstOk).every((x) => x.plan === 'ok')).toBe(true)
    expect(runs.slice(firstOk).length).toBeLessThanOrEqual(2)
    await expect(inChat).toHaveCount(0, { timeout: 10_000 })
    await expect.poll(async () => (await session())?.signIn, { timeout: 10_000 }).toBeUndefined()
    await shot(r, 'auth-after-sign-in')
  } finally {
    await r.done()
  }
})
