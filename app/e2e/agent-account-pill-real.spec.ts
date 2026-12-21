import { test, expect, _electron as electron, type Page, type Locator } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, copyFileSync, writeFileSync, chmodSync, readFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * Real data: the agent and the account are ONE control under the composer (2026-12-21, "shall we
 * merge these 2?"). The pill says the agent, the account once the agent has several, and its usage;
 * the menu lists each agent with its accounts nested under it.
 *
 * COVE_PERF_DATA = a folder with copies of cove.db and transcripts.sqlite (cloned per run, `cp -c`).
 * ACCOUNTS_JSON = the person's accounts.json (read only; every secret replaced, names, kinds, order,
 * auth and usage kept), else a stand-in of the same mix: 4 Claude, 2 Codex, 1 Antigravity.
 * PILL_SHOTS=<folder> keeps pictures, PILL_PROJECT the Conductor to open (default wepush).
 * No CLI runs for real: Claude, Codex and Antigravity are stand-ins that never answer.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.PILL_SHOTS
const PROJECT = process.env.PILL_PROJECT ?? 'wepush'
const REAL = process.env.ACCOUNTS_JSON

test.skip(!DATA, 'set COVE_PERF_DATA')

const STUB = `#!${process.execPath}
const a = process.argv.slice(2)
if (a[0] === '--version') { console.log('2.1.332 (Claude Code)'); process.exit(0) }
if (a[0] === 'auth' && a[1] === 'status') { console.log(JSON.stringify({ loggedIn: true, subscriptionType: 'max' })); process.exit(0) }
setInterval(() => {}, 1000)
`

function quietEntry(): string {
  const to = join(__dirname, '..', 'out', 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), to)
  return to
}

const FAKE_SECRET = Buffer.from('sk-ant-oat01-' + 'x'.repeat(40)).toString('base64')

function accountsFile(): string {
  if (REAL) {
    const f = JSON.parse(readFileSync(REAL, 'utf8'))
    for (const a of f.accounts) if (a.token) a.token = FAKE_SECRET
    return JSON.stringify({ ...f, chats: {}, picked: {}, moved: {}, limits: {} })
  }
  const now = Date.now()
  const w = (label: string, percent: number, h: number): Record<string, unknown> => ({
    label,
    percent,
    resetsAt: now + h * 3_600_000
  })
  return JSON.stringify({
    accounts: [
      { id: 'claude:t-admin', provider: 'claude', name: 'admin@', kind: 'token', addedAt: now, token: FAKE_SECRET },
      { id: 'claude:t-pung', provider: 'claude', name: 'pung@songpush.com', kind: 'token', addedAt: now, token: FAKE_SECRET },
      { id: 'claude:k', provider: 'claude', name: 'claude api (songpush)', kind: 'apikey', addedAt: now, token: FAKE_SECRET },
      { id: 'codex:h', provider: 'codex', name: 'pung@songpush.com (wepush)', kind: 'home', addedAt: now, home: join(tmpdir(), 'pill-codex-home') }
    ],
    order: {
      claude: ['claude:t-pung', 'claude:t-admin', 'claude:login'],
      codex: ['codex:h', 'codex:login'],
      antigravity: ['antigravity:login']
    },
    defaults: { claude: 'claude:t-pung' },
    usage: {
      'claude:login': { at: now, windows: [w('5-hour', 12, 3), w('Weekly', 64, 70)] },
      'claude:t-pung': { at: now, windows: [w('5-hour', 0, 4), w('Weekly', 41, 60)] },
      'claude:t-admin': { at: now, windows: [w('Weekly', 100, 20)] },
      'codex:login': { at: now, windows: [w('5h', 100, 2), w('Week', 65, 90)] },
      'codex:h': { at: now, windows: [w('5h', 8, 2), w('Week', 22, 90)] },
      'antigravity:login': { at: now, windows: [w('Gemini', 100, 5), w('Gemini 5h', 0, 5)] }
    },
    limits: {},
    chats: {},
    picked: {},
    auth: {}
  })
}

test('real data: one Agent control picks the agent and its account', async () => {
  test.setTimeout(300_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-pill-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  writeFileSync(join(data, 'accounts.json'), accountsFile())
  const fake = mkdtempSync(join(tmpdir(), 'cove-pill-fake-'))
  for (const bin of ['claude', 'codex', 'agy']) {
    writeFileSync(join(fake, bin), STUB)
    chmodSync(join(fake, bin), 0o755)
  }
  if (OUT) mkdirSync(OUT, { recursive: true })
  const app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', quietEntry()],
    env: {
      ...process.env,
      PATH: `${fake}:${process.env.PATH}`,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      COVE_E2E_AGY_BIN: join(fake, 'agy'),
      NODE_ENV: 'production'
    }
  })
  const report: string[] = []
  try {
    // Nothing is asked of the internet: usage comes from the file.
    await app.evaluate(() => {
      globalThis.fetch = (async () => new Response('{}', { status: 404 })) as typeof fetch
    })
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
      await page.waitForTimeout(250)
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

    /** Check the control in one composer, light and dark. */
    const check = async (where: string, scope: Locator): Promise<void> => {
      const pill = scope.locator('.easy-control-btn[title="Which agent and account run this chat"]')
      await page.waitForTimeout(1500)
      if (!(await pill.isVisible())) await scope.locator('.easy-input-agent').first().click()
      await expect(pill).toBeVisible({ timeout: 15_000 })
      // One control: no separate Account pill any more.
      await expect(scope.locator('.easy-control-key', { hasText: /^Account$/ })).toHaveCount(0)
      const menu = scope.locator('.easy-agent-menu')
      const open = async (): Promise<void> => {
        if (!(await menu.isVisible())) await pill.click()
        await expect(menu).toBeVisible()
      }
      const close = async (): Promise<void> => {
        if (await menu.isVisible()) await pill.click()
        await expect(menu).toBeHidden()
      }
      const account = pill.getByTestId('pill-account')
      const agentName = (): Promise<string> => pill.locator('.easy-control-val').innerText()

      await open()
      const groups = await menu.locator('.easy-agent-group').evaluateAll((els) =>
        els.map((g) => ({
          p: g.getAttribute('data-provider'),
          accounts: [...g.querySelectorAll('.easy-account-row:not(.easy-account-add) .easy-control-item-label')].map(
            (e) => (e.firstChild?.textContent ?? '').trim()
          )
        }))
      )
      report.push(`${where} menu: ${groups.map((g) => `${g.p}[${g.accounts.join(', ')}]`).join(' ')}`)
      expect(groups.map((g) => g.p)).toEqual(['claude', 'codex', 'antigravity'])
      // A single account shows no row of its own.
      expect(groups[2].accounts).toEqual([])
      expect(groups[0].accounts.length).toBeGreaterThan(1)
      expect(groups[1].accounts.length).toBeGreaterThan(1)
      for (const dark of [false, true]) {
        await theme(dark)
        await shoot(`${where}-menu-${dark ? 'dark' : 'light'}`)
      }
      await theme(false)
      await close()

      // Pick each Claude account: the pill names it.
      const claudeRows = menu.locator('.easy-agent-group[data-provider="claude"] .easy-account-row:not(.easy-account-add):not([disabled])')
      for (const name of groups[0].accounts.slice(0, 2)) {
        await open()
        await claudeRows.filter({ hasText: name }).first().click()
        await expect.poll(() => account.innerText(), { timeout: 10_000 }).toBe(name)
        report.push(`${where}: picked ${name}, pill says "${await agentName()} · ${await account.innerText()}"`)
      }
      for (const dark of [false, true]) {
        await theme(dark)
        await shoot(`${where}-pill-${dark ? 'dark' : 'light'}`)
      }
      await theme(false)

      // Another agent's account, in one click: the chat moves to Codex on that account.
      const codexName = groups[1].accounts[0]
      await open()
      await menu
        .locator('.easy-agent-group[data-provider="codex"] .easy-account-row', { hasText: codexName })
        .first()
        .click()
      await expect.poll(agentName, { timeout: 15_000 }).toBe('Codex')
      await expect.poll(() => account.innerText(), { timeout: 15_000 }).toBe(codexName)
      report.push(`${where}: picked Codex · ${codexName}, pill says "${await agentName()} · ${await account.innerText()}"`)
      await shoot(`${where}-on-codex-light`)
      await open()
      await shoot(`${where}-on-codex-menu-light`)
      // Antigravity, a single account: picking the agent is the whole pick, the pill has no account.
      await menu.locator('.easy-agent-row', { hasText: 'Antigravity' }).click()
      await expect.poll(agentName, { timeout: 15_000 }).toBe('Antigravity')
      await expect(account).toHaveCount(0)
      report.push(`${where}: picked Antigravity, pill says "${await agentName()}"`)
      // And back to Claude Code on its first account.
      await open()
      await claudeRows.filter({ hasText: groups[0].accounts[0] }).first().click()
      await expect.poll(agentName, { timeout: 15_000 }).toBe('Claude Code')
      await expect.poll(() => account.innerText(), { timeout: 15_000 }).toBe(groups[0].accounts[0])
      report.push(`${where}: back on Claude Code · ${await account.innerText()}`)
    }

    // 1. The Conductor's box.
    await page
      .getByTestId('sidebar-conductor-row')
      .filter({ hasText: PROJECT })
      .first()
      .locator('.sidebar-conductor-name')
      .click()
    const main = page.locator('[data-conductor-main]').filter({ visible: true }).first()
    await expect(main.locator('textarea.easy-input')).toBeVisible({ timeout: 30_000 })
    await check('conductor', main)

    // 2. A normal chat: a new one (the copy's own chats keep their agents as they are).
    const newChat = page.locator('button[aria-label="New chat"]:visible').first()
    if (await newChat.count()) await newChat.click()
    else await page.locator('.sidebar-chat-row:visible').first().click()
    const chat = page.locator('.easy-chat:visible:not([data-conductor-main])').first()
    await expect(chat.locator('textarea.easy-input')).toBeVisible({ timeout: 30_000 })
    await check('chat', chat)
  } finally {
    console.log(report.join('\n'))
    if (OUT) writeFileSync(join(OUT, 'report.txt'), report.join('\n') + '\n')
    await app.close()
  }
})
