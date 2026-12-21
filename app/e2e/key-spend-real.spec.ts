import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, copyFileSync, writeFileSync, chmodSync, readFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * Real data: an API key's spend in Settings → Agents and in a chat's Account menu (2026-12-18,
 * "Can we show the usage of the api key as well?").
 *
 * COVE_PERF_DATA = copies of cove.db and transcripts.sqlite (cloned per run, `cp -c`).
 * ACCOUNTS_JSON = the person's accounts.json without secrets (its API-key account is kept, with a
 * stand-in key), else a stand-in mix. SPEND_SHOTS=<folder> keeps pictures, SPEND_PROJECT the
 * Conductor to open (default wepush).
 *
 * Earlier days of this month are on file; a stand-in claude answers two turns on the key with the
 * real CLI's shape (per-turn `usage`, `total_cost_usd` adding up over the process), and the
 * numbers shown must be the earlier days plus exactly those two turns.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.SPEND_SHOTS
const PROJECT = process.env.SPEND_PROJECT ?? 'wepush'
const REAL = process.env.ACCOUNTS_JSON
test.skip(!DATA, 'set COVE_PERF_DATA')

const KEY_ID = 'claude:e2e-key'
const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.1.352 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth' && args[1] === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'admin+claude@songpush.com', subscriptionType: 'max' })); process.exit(0) }
if (args[0] === 'mcp' || args[0] === 'update') process.exit(0)
if (args.includes('text')) { console.log('Title'); process.exit(0) }
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
const onKey = !!process.env.ANTHROPIC_API_KEY
const sid = 's-' + Math.random().toString(36).slice(2, 8)
out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-fable-5-2', tools: [] })
// Turn 1: 12,000 tokens for $0.30; turn 2: 20,000 for $0.45 (total 0.75 over the process).
const TURNS = [[12000, 0.3], [20000, 0.45]]
let n = 0, total = 0, running = 0, buf = ''
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
    let msg; try { msg = JSON.parse(line) } catch { continue }
    if (msg.type !== 'user') continue
    const [tok, cost] = TURNS[Math.min(n, 1)]; n++
    total += cost; running += tok
    const reply = onKey ? 'Answered on the API key.' : 'Answered on a plan.'
    if (onKey) require('fs').appendFileSync(process.env.SPEND_LOG, JSON.stringify({ sid, tok, cost }) + '\\n')
    out({ type: 'assistant', message: { id: 'a' + Date.now() + n, role: 'assistant', model: 'claude-fable-5-2', content: [{ type: 'text', text: reply }], usage: { input_tokens: tok - 100, output_tokens: 100 } } })
    out({ type: 'result', subtype: 'success', is_error: false, result: reply,
      total_cost_usd: onKey ? total : 0,
      usage: { input_tokens: 10, cache_read_input_tokens: tok - 1110, cache_creation_input_tokens: 1000, output_tokens: 100 },
      modelUsage: { 'claude-fable-5-2': { inputTokens: running, costUSD: total } } })
  }
})
`

function quietEntry(): string {
  const to = join(__dirname, '..', 'out', 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), to)
  return to
}

const STANDIN_KEY = Buffer.from('sk-ant-api03-' + 'E2eSpendKeyNotReal_'.repeat(3)).toString('base64')

function accountsFile(): { json: string; keyId: string; keyName: string } {
  if (REAL) {
    const f = JSON.parse(readFileSync(REAL, 'utf8'))
    for (const a of f.accounts) if (a.token) a.token = a.kind === 'apikey' ? STANDIN_KEY : Buffer.from('sk-ant-oat01-' + 'x'.repeat(40)).toString('base64')
    const key = f.accounts.find((a: { kind: string }) => a.kind === 'apikey')
    if (key) return { json: JSON.stringify({ ...f, chats: {}, picked: {} }), keyId: key.id, keyName: key.name }
  }
  const now = Date.now()
  return {
    keyId: KEY_ID,
    keyName: 'claude api (songpush)',
    json: JSON.stringify({
      accounts: [
        { id: 'claude:t-pung', provider: 'claude', name: 'pung@songpush.com', kind: 'token', addedAt: now, token: Buffer.from('sk-ant-oat01-' + 'x'.repeat(40)).toString('base64') },
        { id: KEY_ID, provider: 'claude', name: 'claude api (songpush)', kind: 'apikey', addedAt: now, token: STANDIN_KEY, keyAuth: 'x-api-key' }
      ],
      order: { claude: ['claude:t-pung', 'claude:login', KEY_ID] },
      defaults: { claude: 'claude:t-pung' },
      usage: {}, limits: {}, chats: {}, picked: {}, auth: {}
    })
  }
}

test('real data: an API key shows what it cost, today and this month', async () => {
  test.setTimeout(300_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-spend-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const acc = accountsFile()
  writeFileSync(join(data, 'accounts.json'), acc.json)
  // Earlier this month (never today, never last month): $2.40 over 3 turns, 410k tokens.
  const now = new Date()
  const earlier = new Date(now.getFullYear(), now.getMonth(), Math.max(1, now.getDate() - 1), 12)
  const sameMonth = earlier.getMonth() === now.getMonth() && earlier.getDate() !== now.getDate()
  const p = (n: number): string => String(n).padStart(2, '0')
  const dk = `${earlier.getFullYear()}-${p(earlier.getMonth() + 1)}-${p(earlier.getDate())}`
  if (sameMonth)
    writeFileSync(
      join(data, 'key-spend.json'),
      JSON.stringify({ [acc.keyId]: { [dk]: { tokens: 410_000, costUsd: 2.4, turns: 3 } } })
    )
  const fake = mkdtempSync(join(tmpdir(), 'cove-spend-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  if (OUT) mkdirSync(OUT, { recursive: true })
  const app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', quietEntry()],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      SPEND_LOG: join(fake, 'turns.log'),
      NODE_ENV: 'production'
    }
  })
  const report: string[] = []
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const theme = (dark: boolean): Promise<void> =>
      page.evaluate((d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'), dark)
    const shoot = async (name: string): Promise<void> => {
      if (!OUT) return
      await page.waitForTimeout(300)
      await page.screenshot({ path: join(OUT, `${name}.png`) })
    }
    await page.evaluate(async (name) => {
      const tree = await window.cove.storeTree()
      if (tree.flatMap((g) => g.workspaces).some((x) => x.name === name)) return
      const st = (await window.cove.spacesList()) as { spaces: { id: string }[] }
      for (const sp of st.spaces) {
        await window.cove.spacesSwitch(sp.id)
        const t = await window.cove.storeTree()
        if (t.flatMap((g) => g.workspaces).some((x) => x.name === name)) return
      }
    }, PROJECT)
    await page
      .getByTestId('sidebar-conductor-row')
      .filter({ hasText: PROJECT })
      .first()
      .locator('.sidebar-conductor-name')
      .click()
    const main = page.locator('[data-conductor-main]').filter({ visible: true }).first()
    const box = main.locator('textarea.easy-input')
    await expect(box).toBeVisible({ timeout: 30_000 })
    const pill = main.locator('.easy-control-btn[title="Which agent and account run this chat"]')
    await page.waitForTimeout(1500)
    if (!(await pill.isVisible())) await main.locator('.easy-input-agent').first().click()
    await expect(pill).toBeVisible({ timeout: 15_000 })
    const menu = main.locator('.easy-control-menu-wide')
    const keyRow = menu.locator('.easy-account-row', { hasText: acc.keyName }).first()
    await pill.click()
    await keyRow.click()
    await expect(pill.locator('[data-testid="pill-account"]')).toHaveText(acc.keyName, { timeout: 10_000 })
    await page.waitForTimeout(2500)

    // Two turns on the key.
    for (const text of ['First question on the key', 'Second question on the key']) {
      await box.fill(text)
      await box.press('Enter')
      await expect(main.getByText('Answered on the API key.').last()).toBeVisible({ timeout: 30_000 })
      await page.waitForTimeout(1500)
    }
    await page.waitForTimeout(2500) // the 2 s "changed" signal

    // Every turn the stand-in answered on the key (Main may get a turn of its own on restart).
    const turns = readFileSync(join(fake, 'turns.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    report.push(`turns on the key: ${turns.map((t) => `${t.sid} ${t.tok} $${t.cost}`).join(' ; ')}`)
    const cost = turns.reduce((s: number, t: { cost: number }) => s + t.cost, 0)
    const tokens = turns.reduce((s: number, t: { tok: number }) => s + t.tok, 0)
    const usd = (n: number): string => `$${n.toFixed(2)}`
    const want = {
      today: usd(cost),
      month: usd(cost + (sameMonth ? 2.4 : 0)),
      tokens: `${Math.round(tokens / 1000)}k tokens · ${turns.length} turns`
    }
    // The chat's Account menu.
    if (!(await pill.isVisible())) await main.locator('.easy-input-agent').first().click()
    await pill.click()
    await expect(menu).toBeVisible()
    const hint = keyRow.locator('.easy-control-item-hint')
    await expect(hint).toHaveText(`API key · Today ${want.today} · This month ${want.month}`, {
      timeout: 10_000
    })
    report.push(`menu: ${await hint.innerText()}`)
    for (const dark of [false, true]) {
      await theme(dark)
      await shoot(`menu-${dark ? 'dark' : 'light'}`)
    }
    await pill.click()
    await theme(false)

    // Settings → Agents.
    await page.click('.sidebar-settings[title="Settings"]')
    await page.click('.settings-nav-item:has-text("Agents")')
    const card = page.locator('.settings-account', { hasText: acc.keyName }).first()
    const spend = card.getByTestId('key-spend')
    await spend.scrollIntoViewIfNeeded()
    await expect(spend).toContainText(`Today${want.today}`)
    await expect(spend).toContainText(want.tokens)
    await expect(spend).toContainText(`This month${want.month}`)
    report.push(`settings: ${(await spend.innerText()).replace(/\n/g, ' | ')}`)
    for (const dark of [false, true]) {
      await theme(dark)
      await page.waitForTimeout(300)
      if (OUT) {
        await card.screenshot({ path: join(OUT, `settings-card-${dark ? 'dark' : 'light'}.png`) })
        await shoot(`settings-${dark ? 'dark' : 'light'}`)
      }
    }
    const onDisk = readFileSync(join(data, 'key-spend.json'), 'utf8')
    expect(onDisk).not.toMatch(/sk-ant/)
  } finally {
    console.log(report.join('\n'))
    if (OUT) writeFileSync(join(OUT, 'report.txt'), report.join('\n') + '\n')
    await app.close()
  }
})
