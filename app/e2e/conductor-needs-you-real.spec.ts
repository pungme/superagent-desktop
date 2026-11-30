import { test, expect, _electron as electron, type Page, type Locator } from '@playwright/test'
import { join } from 'path'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync
} from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * Needs you on a COPY of the user's real stores (COVE_PERF_DATA = a folder holding copies of
 * cove.db and transcripts.sqlite; cloned again here, so the folder is never written), 17+ agents:
 *  - #168 gets an ask block as its last message (question, next line, options): amber, the options
 *    on its card, answered there ("Sent: …", the card leaves Needs you at once);
 *  - #167 ends on a plain-text question: NOT amber, no buttons;
 *  - #174 is marked Needs you in the real store with nothing pending: must not be amber;
 *  - #172 (finished) carries an old "Needs you" mark and note: Done;
 *  - #170 asks for a real permission through the app's permission tool: Allow / Deny on its card;
 *  - one agent is running (a stand-in `claude` that stays alive).
 * NEEDS_SHOTS=<folder> saves 2x crops (cards) and views, light and dark, the list and the compact
 * column, and an opened agent (no second Needs you strip). NEEDS_LABEL names the files
 * (before/after); NEEDS_BEFORE=1 skips the new-rule checks, for an old build (COVE_APP_OUT).
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.NEEDS_SHOTS
const LABEL = process.env.NEEDS_LABEL ?? 'after'
const BEFORE = !!process.env.NEEDS_BEFORE
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const PROJECT = 'superagent'
const T = { ask: 168, text: 167, wrong: 174, done: 172, perm: 170 }

const ASK = [
  'The ask-block renderer is in and the relay carries the request.',
  '',
  '```ask',
  JSON.stringify({
    question: 'Run the iPhone capture pass on all 17 screens now?',
    next: 'After you choose, it runs the capture pass and posts the screenshots here.',
    multiple: false,
    options: [
      { label: 'Yes, run it', hint: 'About 4 minutes' },
      { label: 'Only the 5 changed screens' }
    ]
  }),
  '```'
].join('\n')
const TEXT = 'The review notes are in.\n\nShall I start fixing the three findings now?'

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-' + process.pid, model: 'claude-opus-5-5', tools: [] })
process.stdin.on('data', () => {
  out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Working on it.' }] } })
  setInterval(() => {}, 1000)
})
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and NEEDS_SHOTS')

test('real data: Needs you is only a request with choices, answered on the card', async () => {
  test.setTimeout(300_000)
  mkdirSync(OUT!, { recursive: true })
  const fake = mkdtempSync(join(tmpdir(), 'cove-ny-fake-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-ny-home-'))
  const data = mkdtempSync(join(tmpdir(), 'cove-ny-data-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  for (const f of ['cove.db', 'transcripts.sqlite'])
    if (existsSync(join(DATA!, f))) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const db = join(data, 'cove.db')
  const sql = (q: string): string =>
    execFileSync('/usr/bin/sqlite3', [db, q], { encoding: 'utf8' }).trim()
  const wsId = sql(
    `SELECT id FROM workspaces WHERE name = '${PROJECT}' AND conductorChatId IS NOT NULL`
  )
  const main = sql(`SELECT conductorChatId FROM workspaces WHERE id = '${wsId}'`)
  const idOf = (n: number): string =>
    sql(`SELECT id FROM chats WHERE conductorParentId = '${main}' AND ticketNumber = ${n}`)
  const ids = {
    ask: idOf(T.ask),
    text: idOf(T.text),
    wrong: idOf(T.wrong),
    done: idOf(T.done),
    perm: idOf(T.perm)
  }
  const say = (chat: string, text: string): void => {
    const seq = Number(sql(`SELECT IFNULL(MAX(seq),0)+1 FROM chat_events WHERE chatId='${chat}'`))
    const d = JSON.stringify({ kind: 'assistant', text }).replace(/'/g, "''")
    sql(
      `INSERT INTO chat_events(chatId,seq,ts,kind,data) VALUES('${chat}',${seq},${Date.now()},'assistant','${d}')`
    )
  }
  // The clone only: every agent open (17+), the two cases written as the last thing said, and the
  // old marks of the wrong cases (rules from before this change saved them).
  sql(`UPDATE chats SET conductorClosedAt = NULL WHERE conductorParentId = '${main}'`)
  say(ids.ask, ASK)
  say(ids.text, TEXT)
  sql(
    `UPDATE chats SET conductorState='needs-you', conductorStateWhy='waits for your go', conductorStateBy='agent', conductorStateVersion=3, conductorKeepNote='Needs you: it needs a decision from you' WHERE id='${ids.done}'`
  )

  const app = await electron.launch({
    args: ['--force-device-scale-factor=2', join(APP_OUT, 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_MCP_URL_FILE: join(fake, 'mcp-url.txt'),
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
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
    const mcp = readFileSync(join(fake, 'mcp-url.txt'), 'utf8')
    const theme = async (t: 'light' | 'dark'): Promise<void> => {
      await page.evaluate((x) => document.documentElement.setAttribute('data-theme', x), t)
      await page.waitForTimeout(300)
    }
    const file = (n: string, t: string): string => join(OUT!, `${LABEL}-${n}-${t}.png`)
    const both = async (n: string, f: () => Promise<Buffer | void>): Promise<void> => {
      for (const t of ['light', 'dark'] as const) {
        await theme(t)
        const png = await f()
        if (png) writeFileSync(file(n, t), png)
      }
      await theme('light')
    }

    // A running agent, and a real permission prompt from #170.
    const running = sql(
      `SELECT id FROM chats WHERE conductorParentId='${main}' AND ticketNumber=${T.text - 3}`
    )
    await page.evaluate((id) => window.cove.conductorSend(id, 'go on'), running)
    const asked = fetch(
      `${mcp}?ws=${encodeURIComponent(wsId)}&chat=${encodeURIComponent(ids.perm)}`,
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
          params: {
            name: 'permission_prompt',
            arguments: { tool_name: 'Bash', input: { command: 'git push origin main' } }
          }
        })
      }
    )
      .then((r) => r.text())
      .catch(() => '')

    await page.getByTestId('sidebar-conductor-row').filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    const card = (id: string): Locator =>
      panel.locator(`[data-testid=conductor-session][data-chat="${id}"]`)
    await expect(card(ids.ask)).toBeVisible({ timeout: 30_000 })
    await page.waitForTimeout(1500)

    const st = await page.evaluate(
      async (ws) => (await window.cove.conductorGet(ws))!.sessions,
      wsId
    )
    const get = (id: string): (typeof st)[number] => st.find((s) => s.chatId === id)!
    console.log(
      'STATES',
      JSON.stringify(
        Object.fromEntries(
          Object.entries(ids).map(([k, id]) => [k, [get(id).state, get(id).stateWhy ?? '']])
        )
      ),
      'agents',
      st.filter((s) => s.status !== 'closed').length,
      'working',
      st.filter((s) => s.state === 'working').length
    )
    if (!BEFORE) {
      expect(get(ids.ask).state).toBe('needs-you')
      expect(get(ids.ask).ask?.options.length).toBe(2)
      expect(get(ids.ask).ask?.next).toContain('capture pass')
      expect(get(ids.text).state).not.toBe('needs-you')
      expect(get(ids.text).ask).toBeUndefined()
      expect(get(ids.wrong).state).not.toBe('needs-you')
      expect(get(ids.done).state).not.toBe('needs-you')
      for (const s of st)
        if (s.state === 'needs-you')
          expect(!!(s.ask || s.approval), `${s.title} is amber with nothing to answer`).toBe(true)
      await expect(card(ids.ask).getByTestId('conductor-card-ask')).toContainText('17 screens')
      await expect(card(ids.text).getByTestId('conductor-card-ask')).toHaveCount(0)
    }

    // Crops of the cases, 2x, light and dark.
    for (const [name, id] of Object.entries(ids)) {
      await card(id).scrollIntoViewIfNeeded()
      await both(`card-${name}`, () => card(id).screenshot())
    }
    await card(ids.ask).scrollIntoViewIfNeeded()
    await both('list', () => page.screenshot())

    // The compact column beside the browser.
    await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    const compact = page.getByTestId('conductor-compact')
    await expect(compact).toBeVisible({ timeout: 10_000 })
    await compact
      .locator(`[data-testid=conductor-session][data-chat="${ids.ask}"]`)
      .scrollIntoViewIfNeeded()
    await both('compact', () => page.screenshot())
    await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    await expect(page.getByTestId('conductor-compact')).toHaveCount(0, { timeout: 5000 })

    // An opened agent: no second Needs you strip above its chat.
    await card(ids.text).scrollIntoViewIfNeeded()
    await card(ids.text)
      .locator('.cr-open')
      .first()
      .click({ position: { x: 60, y: 14 }, timeout: 10_000 })
    const insp = page.locator(`[data-testid=conductor-inspector][data-chat="${ids.text}"]`).last()
    await expect(insp).toBeVisible({ timeout: 15_000 })
    await page.waitForTimeout(900)
    if (!BEFORE) await expect(page.getByTestId('fleet-ask')).toHaveCount(0)
    console.log('FLEET-ASK', await page.getByTestId('fleet-ask').count())
    await both('opened', () => insp.screenshot())
    await page.locator('[aria-label="Back to all agents"]').first().click()
    await expect(card(ids.ask)).toBeVisible({ timeout: 10_000 })

    if (!BEFORE) {
      // Answer from the card: the card leaves Needs you at once, with a receipt.
      await card(ids.ask).scrollIntoViewIfNeeded()
      await card(ids.ask)
        .getByRole('button', { name: /Yes, run it/ })
        .click()
      await expect(card(ids.ask)).not.toHaveAttribute('data-state', 'needs-you', { timeout: 2000 })
      await expect(card(ids.ask).getByTestId('conductor-sent')).toContainText('Sent: Yes, run it')
      await both('card-ask-answered', () => card(ids.ask).screenshot())
      // Allow on the permission card.
      await card(ids.perm).getByTestId('conductor-approve').click()
      expect(await asked).toContain('allow')
      await expect(card(ids.perm)).not.toHaveAttribute('data-state', 'needs-you', { timeout: 3000 })
    }
  } finally {
    await app.close().catch(() => undefined)
    for (const d of [fake, home, data]) rmSync(d, { recursive: true, force: true })
  }
})
