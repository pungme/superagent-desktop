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

const SAID =
  'Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` to sign in again, or use `claude setup-token` and set CLAUDE_CODE_OAUTH_TOKEN for unattended jobs'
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
    process.stderr.write(${JSON.stringify(SAID)} + '\\n')
    out({ type: 'result', subtype: 'success', is_error: true, result: ${JSON.stringify(SAID)} })
  }
})
`

test('real data: an expired sign-in asks on the card, in the chat and to Main; never the raw error', async () => {
  test.setTimeout(300_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-authreal-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  mkdirSync(OUT!, { recursive: true })
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: DATA!,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      NODE_ENV: 'production'
    }
  })
  try {
    const page: Page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const ws = await page.evaluate(async (name) => {
      const list = await window.cove.dotProjects()
      return list.find((p) => p.name === name)?.id ?? null
    }, PROJECT)
    expect(ws).toBeTruthy()
    const state = await page.evaluate((w) => window.cove.conductorGet(w), ws!)
    const open = state!.sessions.filter((s) => s.status !== 'closed')
    console.log(`${PROJECT}: ${open.length} open agents`)
    const target = open.find((s) => s.state !== 'working') ?? open[0]
    const row = page.getByTestId('sidebar-conductor-row').filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name')
    await row.scrollIntoViewIfNeeded()
    await row.click()
    await page.evaluate((id) => window.cove.conductorSend(id, 'show me how it looks like first'), target.chatId)
    const session = (): Promise<{ state?: string; stateWhy?: string; signIn?: unknown } | undefined> =>
      page.evaluate(
        async ([w, id]) => (await window.cove.conductorGet(w))?.sessions.find((x) => x.chatId === id),
        [ws!, target.chatId] as const
      )
    await expect.poll(async () => (await session())?.stateWhy, { timeout: 60_000 }).toBe('sign in')
    expect((await session())?.state).toBe('needs-you')
    const card = page.locator(`[data-testid="sign-in-ask"]`).first()
    await expect(card).toBeVisible({ timeout: 20_000 })
    for (const t of ['light', 'dark'] as const) {
      await page.evaluate((theme) => document.documentElement.setAttribute('data-theme', theme), t)
      await card.scrollIntoViewIfNeeded()
      await page.waitForTimeout(400)
      await page.screenshot({ path: join(OUT!, `real-card-${t}.png`) })
    }
    await page.locator(`[data-testid="conductor-session"][data-chat="${target.chatId}"] .cr-open`).first().click()
    const inChat = page.getByTestId('agent-docked-chat').getByTestId('sign-in-card')
    await expect(inChat).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('agent-docked-chat').getByText('Run `claude auth login`')).toHaveCount(0)
    await expect(page.getByTestId('agent-docked-chat').getByText('ended the turn without a response')).toHaveCount(0)
    for (const t of ['light', 'dark'] as const) {
      await page.evaluate((theme) => document.documentElement.setAttribute('data-theme', theme), t)
      await page.waitForTimeout(400)
      await page.screenshot({ path: join(OUT!, `real-chat-${t}.png`) })
    }
  } finally {
    await app.close()
  }
})
