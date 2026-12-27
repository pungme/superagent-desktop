import { test, expect, _electron as electron, type Page } from '@playwright/test'
import {
  chmodSync,
  copyFileSync,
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
 * An outage on a COPY of the person's real stores (COVE_PERF_DATA, a clone this spec may write).
 * 2026-12-22: supercut's Conductor and #588 filled with ~30 identical "API Error: Can't reach the
 * API server (ENOTFOUND)" bubbles, one per automatic retry. Now:
 *  1. the old runs in the real transcripts read as one line (Main of OFF_PROJECT, then the agent);
 *  2. a live outage (a stand-in `claude` that fails while OFF_FLAG exists; COVE_E2E_OFFLINE_FILE
 *     makes the reachability check agree) shows ONE "Offline: waiting…" line and no error bubble,
 *     relaunches nothing while offline, and carries on by itself once the flag is gone.
 * Opt-in: OFF_SHOTS=<dir>, OFF_PROJECT (default supercut), OFF_TICKET (default 588).
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.OFF_SHOTS
const PROJECT = process.env.OFF_PROJECT ?? 'supercut'
const TICKET = Number(process.env.OFF_TICKET ?? 588)
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and OFF_SHOTS')

const SAID = "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)"
const fakeCli = (flag: string, log: string): string => `#!${process.execPath}
const fs = require('node:fs')
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) { console.log('Title'); process.exit(0) }
fs.appendFileSync(${JSON.stringify(log)}, process.cwd() + '\\n')
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-offline-real', model: 'claude-fable-5-2', tools: [] })
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    buf = buf.slice(nl + 1)
    if (fs.existsSync(${JSON.stringify(flag)})) {
      out({ type: 'assistant', isApiErrorMessage: true, message: { role: 'assistant', content: [{ type: 'text', text: ${JSON.stringify(SAID)} }] } })
      out({ type: 'result', subtype: 'success', is_error: true, result: ${JSON.stringify(SAID)} })
    } else {
      out({ type: 'assistant', message: { id: 'm-' + Date.now(), role: 'assistant', content: [{ type: 'text', text: 'Back to work: picking up where I stopped.' }] } })
      out({ type: 'result', subtype: 'success', is_error: false, result: 'Back to work: picking up where I stopped.' })
    }
  }
})
`

async function shots(page: Page, name: string): Promise<void> {
  for (const t of ['light', 'dark'] as const) {
    await page.evaluate((theme) => document.documentElement.setAttribute('data-theme', theme), t)
    await page.waitForTimeout(500)
    await page.screenshot({ path: join(OUT!, `${name}-${t}.png`) })
  }
}

test('real data: an outage is one line, and the agent carries on when the network is back', async () => {
  test.setTimeout(300_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-offline-fake-'))
  const flag = join(fake, 'offline')
  const log = join(fake, 'launches.log')
  writeFileSync(join(fake, 'claude'), fakeCli(flag, log))
  chmodSync(join(fake, 'claude'), 0o755)
  writeFileSync(log, '')
  mkdirSync(OUT!, { recursive: true })
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry, '--use-mock-keychain', '--password-store=basic'],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: DATA!,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      COVE_E2E_OFFLINE_FILE: flag,
      NODE_ENV: 'production'
    }
  })
  try {
    const page: Page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 }).catch(() => {})
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    await page.waitForTimeout(6000)
    const ws = await page.evaluate(async (name) => {
      const find = async (): Promise<string | null> =>
        (await window.cove.storeTree()).flatMap((g) => g.workspaces).find((x) => x.name === name)
          ?.id ?? null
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
    const row = page
      .getByTestId('sidebar-conductor-row')
      .filter({ hasText: PROJECT })
      .first()
      .locator('.sidebar-conductor-name')
    await row.scrollIntoViewIfNeeded()
    await row.click()
    await page.waitForTimeout(3000)

    // 1. Main's old run of ~30 bubbles: one line now.
    await expect(page.getByText(SAID)).toHaveCount(0, { timeout: 20_000 })
    await expect(
      page.getByText(/Was offline: \d+ tries|Offline: waiting for the network/).first()
    ).toBeVisible({
      timeout: 20_000
    })
    await shots(page, 'main-latest')
    // The folded old run itself, scrolled into view (the chat opens at its newest message).
    const folded = page.getByText(/Was offline: \d+ tries/).last()
    if (await folded.count()) {
      await page.mouse.wheel(0, -200)
      await folded.scrollIntoViewIfNeeded()
      await shots(page, 'main-history')
    }

    // 2. The agent: its old run folded too.
    const state = await page.evaluate((w) => window.cove.conductorGet(w), ws!)
    const target =
      state!.sessions.find((s) => s.ticketNumber === TICKET) ??
      state!.sessions.find((s) => s.status !== 'closed')!
    await page
      .locator(`[data-testid="conductor-session"][data-chat="${target.chatId}"] .cr-open`)
      .first()
      .click()
    const chat = page.getByTestId('agent-docked-chat')
    await page.waitForTimeout(2500)
    await expect(chat.getByText(SAID)).toHaveCount(0)
    await shots(page, 'agent-history')

    // 3. A live outage: one line, counted, nothing relaunched while offline.
    writeFileSync(flag, '1')
    await page.evaluate((id) => window.cove.conductorSend(id, 'status'), target.chatId)
    const live = chat.getByText(/^Offline: waiting for the network/)
    await expect(live).toHaveCount(1, { timeout: 60_000 })
    const launches = (): string[] => readFileSync(log, 'utf8').split('\n').filter(Boolean)
    const before = launches().length
    await page.waitForTimeout(45_000)
    await expect(live).toHaveCount(1)
    await expect(chat.getByText(SAID)).toHaveCount(0)
    // Other chats may start once (a heartbeat wakes Main), but nothing is relaunched over and over.
    const during = launches().slice(before)
    const perFolder = new Map<string, number>()
    for (const cwd of during) perFolder.set(cwd, (perFolder.get(cwd) ?? 0) + 1)
    console.log('launches while offline', JSON.stringify([...perFolder]))
    if (process.env.OFF_CWD) expect(perFolder.get(process.env.OFF_CWD) ?? 0).toBe(0)
    expect(Math.max(0, ...perFolder.values())).toBeLessThanOrEqual(1)
    await shots(page, 'agent-offline')

    // 4. Back online: the same line says so, the agent carries on once by itself.
    rmSync(flag)
    await expect(chat.getByText(/Back online, carrying on/)).toHaveCount(1, { timeout: 60_000 })
    await expect(chat.getByText('Back to work: picking up where I stopped.')).toHaveCount(1, {
      timeout: 30_000
    })
    await expect(chat.getByText(/^Offline: waiting for the network/)).toHaveCount(0)
    await page.waitForTimeout(20_000)
    await expect(chat.getByText('Back to work: picking up where I stopped.')).toHaveCount(1)
    await shots(page, 'agent-back-online')
  } finally {
    if (existsSync(flag)) rmSync(flag)
    await app.close()
  }
})
