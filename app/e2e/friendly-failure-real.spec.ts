import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * An expired sign-in on a COPY of the person's real stores (COVE_PERF_DATA, a clone this spec may
 * write): every account refuses with the screenshot's words (a stand-in `claude`), one of the
 * project's real agents is sent a message, and its card, its chat and Main must ask for a sign-in.
 * Opt-in: AUTH_SHOTS=<dir>, AUTH_PROJECT (default wepush). Launched through quiet-launch.cjs.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.AUTH_SHOTS
const PROJECT = process.env.AUTH_PROJECT ?? 'wepush'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and AUTH_SHOTS')

const MODE = process.env.FRIENDLY_MODE ?? 'offline'
const SAID =
  MODE === 'offline'
    ? "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)"
    : 'Invalid auth token · Fix external auth token · Invalid Authorization header value from CLAUDE_CODE_OAUTH_TOKEN: it contains a replacement character (U+FFFD) at character 6 (107 characters).'
const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'campaigns@songpush.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) { console.log('Title'); process.exit(0) }
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-auth-real', model: 'claude-fable-5-2', tools: [] })
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    buf = buf.slice(nl + 1)
    out({ type: 'assistant', isApiErrorMessage: true, message: { role: 'assistant', isApiErrorMessage: true, content: [{ type: 'text', text: ${JSON.stringify(SAID)} }] } })
    process.stderr.write(${JSON.stringify(SAID)} + '\\n')
    out({ type: 'result', subtype: 'success', is_error: true, result: ${JSON.stringify(SAID)} })
  }
})
`

test('real data: friendly failure line in the chat', async () => {
  test.setTimeout(240_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-friendly-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  mkdirSync(OUT!, { recursive: true })
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry, '--use-mock-keychain', '--password-store=basic'],
    env: { ...process.env, COVE_E2E_QUIET: '1', COVE_USER_DATA: DATA!, COVE_E2E_CLAUDE_BIN: join(fake, 'claude'), COVE_E2E_OFFLINE: '1', NODE_ENV: 'production' }
  })
  try {
    const page: Page = await app.firstWindow()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    await page.waitForTimeout(6000)
    const ws = await page.evaluate(async (name) => {
      const find = async (): Promise<string | null> =>
        (await window.cove.storeTree()).flatMap((g) => g.workspaces).find((x) => x.name === name)?.id ?? null
      let id = await find()
      if (id) return id
      const st = (await window.cove.spacesList()) as { spaces: { id: string }[] }
      for (const sp of st.spaces) {
        await window.cove.spacesSwitch(sp.id)
        id = await find()
        if (id) return id
      }
      return null
    }, PROJECT)
    expect(ws).toBeTruthy()
    const state = await page.evaluate((w) => window.cove.conductorGet(w), ws!)
    const open = state!.sessions.filter((s) => s.status !== 'closed')
    const target = open.find((s) => s.state !== 'working') ?? open[0]
    const row = page.getByTestId('sidebar-conductor-row').filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name')
    await row.scrollIntoViewIfNeeded()
    await row.click()
    await page.locator(`[data-testid="conductor-session"][data-chat="${target.chatId}"] .cr-open`).first().click()
    await page.evaluate((id) => window.cove.conductorSend(id, 'status'), target.chatId)
    const chat = page.getByTestId('agent-docked-chat')
    const want = MODE === 'offline' ? /No internet\. I'll retry|Offline: waiting for the network/ : /sign-in|Sign in|signing in/i
    
    await expect(chat.getByText(want).first()).toBeVisible({ timeout: 60_000 })
    await expect(chat.getByText(/Authorization header|FFFD|OAUTH_TOKEN|ENOTFOUND/)).toHaveCount(0)
    for (const t of ['light', 'dark'] as const) {
      await page.evaluate((theme) => document.documentElement.setAttribute('data-theme', theme), t)
      await page.waitForTimeout(400)
      await page.screenshot({ path: join(OUT!, `friendly-${MODE}-${t}.png`) })
    }
  } finally {
    await app.close()
  }
})
