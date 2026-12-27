import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, copyFileSync, writeFileSync, chmodSync, readFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * Real data: API-key accounts in a chat's Account menu (2026-12-18, "why cant i switch to add api
 * key?", then "ive already added api key but its not there").
 *
 * COVE_PERF_DATA = a folder with copies of cove.db and transcripts.sqlite (cloned per run, `cp -c`).
 * ACCOUNTS_JSON = the person's accounts.json (read only; tokens are dropped, names, kinds, order and
 * usage kept), else a stand-in of the same mix: two setup-token accounts and the login.
 * APIKEY_SHOTS=<folder> keeps pictures, APIKEY_PROJECT the Conductor to open (default wepush).
 *
 * 1. The bug: a key added in Settings while a chat is open shows up in that chat's menu.
 * 2. Hand-picking still works with the real mix: pick the key, pick a token account back.
 * 3. "Add API key…" in the menu: paste a key, it is checked, saved and the chat moves to it.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.APIKEY_SHOTS
const PROJECT = process.env.APIKEY_PROJECT ?? 'wepush'
const REAL = process.env.ACCOUNTS_JSON
const ADD_ROW = process.env.APIKEY_ADD_ROW !== '0'

test.skip(!DATA, 'set COVE_PERF_DATA')

const FAKE = `#!${process.execPath}
const a = process.argv.slice(2)
if (a[0] === '--version') { console.log('2.1.332 (Claude Code)'); process.exit(0) }
if (a[0] === 'auth' && a[1] === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'admin+claude@songpush.com', subscriptionType: 'max' })); process.exit(0) }
setInterval(() => {}, 1000)
`

function quietEntry(): string {
  const to = join(__dirname, '..', 'out', 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), to)
  return to
}

/** The person's accounts without any secret and without API-key accounts (the test adds one). */
function accountsFile(): string {
  const now = Date.now()
  const week = (pct: number, label = 'Weekly'): Record<string, unknown> => ({
    label,
    percent: pct,
    resetsAt: now + 3 * 86_400_000
  })
  if (REAL) {
    const f = JSON.parse(readFileSync(REAL, 'utf8'))
    const keep = f.accounts.filter((a: { kind: string }) => a.kind !== 'apikey')
    for (const a of keep) if (a.token) a.token = Buffer.from('sk-ant-oat01-' + 'x'.repeat(40)).toString('base64')
    const ids = new Set(keep.map((a: { id: string }) => a.id))
    for (const p of Object.keys(f.order ?? {}))
      f.order[p] = f.order[p].filter((id: string) => ids.has(id) || id.endsWith(':login'))
    return JSON.stringify({ ...f, accounts: keep, chats: {}, picked: {} })
  }
  const tok = Buffer.from('sk-ant-oat01-' + 'x'.repeat(40)).toString('base64')
  return JSON.stringify({
    accounts: [
      { id: 'claude:t-admin', provider: 'claude', name: 'admin@', kind: 'token', addedAt: now, token: tok },
      { id: 'claude:t-pung', provider: 'claude', name: 'pung@songpush.com', kind: 'token', addedAt: now, token: tok }
    ],
    order: { claude: ['claude:t-pung', 'claude:t-admin', 'claude:login'] },
    defaults: { claude: 'claude:t-pung' },
    usage: {
      'claude:t-pung': { at: now, windows: [{ label: '5-hour', percent: 0, resetsAt: now + 3_600_000 }, week(100), week(0, 'Weekly Fable')] },
      'claude:t-admin': { at: now, windows: [week(100), week(0, 'Weekly Fable')] }
    },
    limits: {},
    chats: {},
    picked: {},
    auth: {}
  })
}

const KEY = 'sk-ant-api03-' + 'E2eTestKeyNotReal_'.repeat(3)
const KEY2 = 'sk-ant-api03-' + 'SecondE2eKeyNotReal'.repeat(3)

test('real data: API-key accounts in the chat Account menu', async () => {
  test.setTimeout(300_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-apikey-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  writeFileSync(join(data, 'accounts.json'), accountsFile())
  const fake = mkdtempSync(join(tmpdir(), 'cove-apikey-fake-'))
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
      NODE_ENV: 'production'
    }
  })
  const report: string[] = []
  try {
    // Anthropic is never asked: GET /v1/models answers 200 for any key.
    await app.evaluate(() => {
      globalThis.fetch = (async (url: string | URL) =>
        String(url).includes('api.anthropic.com/v1/models')
          ? new Response('{"data":[]}', { status: 200 })
          : new Response('{}', { status: 404 })) as typeof fetch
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

    // The project may sit in another space of the copy: switch to its space first.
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
    await expect(main.locator('textarea.easy-input')).toBeVisible({ timeout: 30_000 })
    const pill = main.locator('.easy-control-btn[title="Which agent and account run this chat"]')
    // In a narrow column the settings are folded behind the agent's logo in the box.
    await page.waitForTimeout(1500)
    if (!(await pill.isVisible())) await main.locator('.easy-input-agent').first().click()
    await expect(pill).toBeVisible({ timeout: 15_000 })
    const menu = main.locator('.easy-control-menu-wide')
    const names = (): Promise<string[]> =>
      menu.locator('.easy-agent-group[data-provider="claude"] .easy-account-row:not(.easy-account-add) .easy-control-item-label').evaluateAll((els) =>
        els.map((e) => (e.firstChild?.textContent ?? '').trim())
      )
    const open = async (): Promise<void> => {
      if (!(await menu.isVisible())) await pill.click()
      await expect(menu).toBeVisible()
    }
    const close = async (): Promise<void> => {
      if (await menu.isVisible()) await pill.click()
      await expect(menu).toBeHidden()
    }
    const onAccount = (): Promise<string> =>
      pill.locator('[data-testid="pill-account"]').innerText()

    // 1. The bug: the chat is open (its list loaded), a key is added the Settings way.
    await open()
    const before = await names()
    report.push(`menu before: ${before.join(' | ')}`)
    await close()
    await page.evaluate((k) => window.cove.accountsAddClaude('claude api (songpush)', k), KEY)
    // The menu is NOT reopened yet: the pill's list must have heard of it by itself.
    await expect
      .poll(async () => {
        await open()
        const n = await names()
        await close()
        return n
      }, { timeout: 5000 })
      .toContain('claude api (songpush)')
    await open()
    const after = await names()
    report.push(`menu after Settings add: ${after.join(' | ')}`)
    expect(after.length).toBe(before.length + 1)
    for (const dark of [false, true]) {
      await theme(dark)
      await shoot(`menu-with-key-${dark ? 'dark' : 'light'}`)
    }
    await theme(false)

    // 2. Hand-picks with the real mix: the key, then each other account, stick.
    const pick = async (name: string): Promise<void> => {
      await open()
      await menu.locator('.easy-account-row', { hasText: name }).first().click()
      await expect.poll(onAccount, { timeout: 10_000 }).toBe(name)
      await page.waitForTimeout(1500)
      expect(await onAccount()).toBe(name)
      report.push(`picked ${name}: pill says ${await onAccount()}`)
    }
    await pick('claude api (songpush)')
    for (const n of before) await pick(n)
    await pick('claude api (songpush)')
    await shoot('chat-on-key-light')

    // 3. Add API key… right in the menu.
    if (ADD_ROW) {
      await open()
      const add = menu.locator('.easy-account-add')
      await expect(add).toBeVisible()
      for (const dark of [false, true]) {
        await theme(dark)
        await shoot(`menu-add-row-${dark ? 'dark' : 'light'}`)
      }
      await theme(false)
      await add.click()
      const form = menu.locator('[data-testid="account-key-form"]')
      await expect(form).toBeVisible()
      const keyBox = form.locator('input[name="key"]')
      await expect(keyBox).toBeFocused()
      await keyBox.fill('not a key')
      await form.locator('button[type="submit"]').click()
      await expect(form.locator('.easy-account-key-error')).toBeVisible()
      report.push(`bad key: ${await form.locator('.easy-account-key-error').innerText()}`)
      await keyBox.fill(KEY2)
      await form.locator('input[name="name"]').fill('Console key')
      for (const dark of [false, true]) {
        await theme(dark)
        await shoot(`key-form-${dark ? 'dark' : 'light'}`)
      }
      await theme(false)
      await form.locator('button[type="submit"]').click()
      await expect(menu).toBeHidden({ timeout: 10_000 })
      await expect.poll(onAccount, { timeout: 10_000 }).toBe('Console key')
      report.push(`added in the menu: pill says ${await onAccount()}`)
      for (const dark of [false, true]) {
        await theme(dark)
        await shoot(`chat-on-new-key-${dark ? 'dark' : 'light'}`)
        await open()
        await shoot(`menu-after-add-${dark ? 'dark' : 'light'}`)
        await close()
      }
      // The key never reaches the window's text, nor the file in the clear.
      expect(await page.content()).not.toContain(KEY2)
      expect(readFileSync(join(data, 'accounts.json'), 'utf8')).not.toContain(KEY2)
      // Esc leaves the form without closing the menu's chat, and nothing is added.
      await open()
      await menu.locator('.easy-account-add').click()
      await page.keyboard.press('Escape')
      await expect(menu.locator('[data-testid="account-key-form"]')).toBeHidden()
      await close()
    }
  } finally {
    console.log(report.join('\n'))
    if (OUT) writeFileSync(join(OUT, 'report.txt'), report.join('\n') + '\n')
    await app.close()
  }
})

