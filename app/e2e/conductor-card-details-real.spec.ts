import { test, expect, _electron as electron, type Page, type Locator } from '@playwright/test'
import { join } from 'path'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'
import { OWN_HOOK_JS } from '../src/test/own-app'

/**
 * An agent card's summary and its expanded details on a COPY of the user's real stores
 * (COVE_PERF_DATA = a folder holding copies of cove.db and transcripts.sqlite; cloned again here, so
 * the folder is never written). Set up like the 2026-11-29 screenshot:
 *  - #164 "Loosen build-slot and load limits" rewound to the moment the Conductor had just sent it a
 *    long message ("More from the user: …"): the card must show the agent's own words, a muted
 *    "New instruction" note, and the details the message in full, folded, labelled as received;
 *  - two agents queued for a build slot behind a third (a stand-in `claude` asks the real
 *    PreToolUse gate on a busy fake load): "Tests, waiting for a build slot · N ahead · …" + Run now;
 *  - #158, whose last report is 4,600 characters: the details show it whole, scrollable.
 * DETAILS_SHOTS=<folder> saves 2x crops of each card, collapsed and expanded, light and dark.
 * DETAILS_BEFORE=1 takes the same crops of an old build (COVE_APP_OUT) without the new checks.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.DETAILS_SHOTS
const BEFORE = !!process.env.DETAILS_BEFORE
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const PROJECT = 'superagent'
const REWIND = { ticket: 164, seq: 88 }
const LONG = 158
const CONDUCTOR_SENT = 'More from the user:'

/** A stand-in `claude`: HEAVY-<tag> asks the app's real gate for a build slot and holds it. */
const FAKE = `#!${process.execPath}
${OWN_HOOK_JS}const fs = require('fs')
const path = require('path')
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) { console.log('Header'); process.exit(0) }
const sid = 's-' + process.pid
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5-5', tools: [] })
async function heavy(tag) {
  const id = 'tu-' + tag
  out({ type: 'assistant', message: { id: 't' + tag, role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Changes are in; running the full unit suite before pushing.' }] } })
  out({ type: 'assistant', message: { id: 'h' + tag, role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'npx vitest run' } }] } })
  await fetch(ownHook() + '/PreToolUse', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-cove-workspace': process.env.COVE_WORKSPACE_ID || '' },
    body: JSON.stringify({ session_id: sid, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'npx vitest run' }, tool_use_id: id })
  })
  fs.appendFileSync(process.env.FAKE_LOG, 'GRANTED-' + tag + '\\n')
  setInterval(() => {}, 1000)
}
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
    let msg; try { msg = JSON.parse(line) } catch { continue }
    if (msg.type !== 'user') continue
    const text = typeof msg.message.content === 'string' ? msg.message.content : msg.message.content.map((p) => p.text || '').join('')
    const m = text.match(/HEAVY-(\\w+)/)
    if (m) heavy(m[1])
  }
})
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and DETAILS_SHOTS')

test('real data: a card says what the agent does; its details add, never repeat', async () => {
  test.setTimeout(300_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-details-fake-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-details-home-'))
  const log = join(fake, 'messages.log')
  const loadFile = join(fake, 'load')
  writeFileSync(loadFile, '89 18')
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  const data = mkdtempSync(join(tmpdir(), 'cove-details-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    if (existsSync(join(DATA!, f))) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const db = join(data, 'cove.db')
  const sql = (q: string): string =>
    execFileSync('/usr/bin/sqlite3', [db, q], { encoding: 'utf8' }).trim()
  const wsId = sql(
    `SELECT id FROM workspaces WHERE name = '${PROJECT}' AND conductorChatId IS NOT NULL`
  )
  const idOf = (n: number): string =>
    sql(
      `SELECT c.id FROM chats c JOIN workspaces w ON w.conductorChatId = c.conductorParentId WHERE w.id = '${wsId}' AND c.ticketNumber = ${n}`
    )
  const rewound = idOf(REWIND.ticket)
  const long = idOf(LONG)
  // The clone only: #164 back at the screenshot's moment, and the closed agents open again (17+).
  sql(`DELETE FROM chat_events WHERE chatId = '${rewound}' AND seq > ${REWIND.seq}`)
  sql(
    `UPDATE chats SET conductorSummary = NULL, conductorClosedAt = NULL WHERE id IN ('${rewound}', '${long}')`
  )
  sql(
    `UPDATE chats SET conductorClosedAt = NULL WHERE conductorParentId = (SELECT conductorChatId FROM workspaces WHERE id = '${wsId}')`
  )
  // Three quiet agents whose folders exist take the build-slot queue.
  const quiet = sql(
    `SELECT id || '|' || IFNULL(cwd, '') FROM chats WHERE conductorParentId = (SELECT conductorChatId FROM workspaces WHERE id = '${wsId}') AND id NOT IN ('${rewound}', '${long}') ORDER BY updatedAt DESC LIMIT 40`
  )
    .split('\n')
    .map((l) => l.split('|'))
    .filter(([, cwd]) => cwd && existsSync(cwd))
    .map(([id]) => id)
    .slice(0, 3)
  expect(quiet).toHaveLength(3)

  const app = await electron.launch({
    args: ['--force-device-scale-factor=2', join(APP_OUT, 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_MCP_URL_FILE: join(fake, 'mcp-url.txt'),
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      COVE_E2E_LOAD: loadFile,
      FAKE_LOG: log,
      HOME: home,
      NODE_ENV: 'production'
    }
  })
  const said = (): string => (existsSync(log) ? readFileSync(log, 'utf8') : '')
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
    mkdirSync(OUT!, { recursive: true })

    // One holds the slot, two wait behind it.
    await page.evaluate(
      ([c]) => void window.cove.conductorSend(c, 'HEAVY-a Run the suite.'),
      [quiet[0]]
    )
    await expect.poll(said, { timeout: 40_000 }).toContain('GRANTED-a')
    for (const [i, id] of quiet.slice(1).entries())
      await page.evaluate(
        ([c, t]) => void window.cove.conductorSend(c, `HEAVY-${t} Run the suite.`),
        [id, 'bcd'[i]]
      )

    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    const compact = page.getByTestId('conductor-compact')
    if (await compact.isVisible())
      await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    const card = (id: string): Locator => panel.locator(`.cr[data-chat="${id}"]`)
    const waiting = quiet[2]
    await expect(card(waiting).getByTestId('conductor-slot')).toBeAttached({ timeout: 40_000 })
    await page.mouse.move(5, 5)
    await page.waitForTimeout(1500)

    const theme = (dark: boolean): Promise<void> =>
      page.evaluate(
        (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
        dark
      )
    const crop = async (id: string, name: string): Promise<void> => {
      const c = card(id)
      await c.scrollIntoViewIfNeeded()
      for (const dark of [false, true]) {
        await theme(dark)
        await page.waitForTimeout(350)
        await c.screenshot({
          path: join(OUT!, `${name}-${dark ? 'dark' : 'light'}.png`),
          scale: 'device'
        })
      }
      await theme(false)
    }
    const expand = async (id: string): Promise<void> => {
      await card(id).hover()
      await card(id).getByRole('button', { name: 'Show details' }).click()
      await page.mouse.move(5, 5)
      if (!BEFORE)
        await expect(card(id).getByTestId('conductor-details')).toBeVisible({ timeout: 10_000 })
      await page.waitForTimeout(700)
    }
    const text = async (l: Locator): Promise<string> => ((await l.textContent()) ?? '').trim()

    for (const [id, name] of [
      [rewound, 'instructed'],
      [waiting, 'slot-waiting'],
      [long, 'long-report']
    ] as const) {
      // Collapsed, with the pointer on it (its toolbar up) as people see it.
      await card(id).hover()
      await page.waitForTimeout(600)
      await crop(id, `${name}-collapsed`)
      await page.mouse.move(5, 5)
      await expand(id)
      await crop(id, `${name}-expanded`)

      if (BEFORE) continue
      const c = card(id)
      const line = await text(c.locator('.cr-row2 .cr-line').first())
      // Never a message it received as its summary.
      expect(line).not.toContain(CONDUCTOR_SENT)
      // Never the same text twice in a card.
      const report = c.getByTestId('conductor-details-report')
      if (await report.count()) {
        const r = await text(report.locator('.cx-report'))
        if (line) expect(r.startsWith(line.replace(/…$/, ''))).toBe(false)
      }
      expect(await text(c.locator('.cr-more'))).not.toContain(line || '\u0000')
    }
    if (!BEFORE) {
      // #164: its own words, a muted note, and the Conductor's message only folded in the details.
      const c = card(rewound)
      await expect(c.getByTestId('conductor-new-instruction')).toHaveText('New instruction')
      const instr = c.getByTestId('conductor-details-instruction')
      await expect(instr).toBeVisible()
      await expect(instr).not.toHaveAttribute('open', '')
      await expect(instr.locator('summary')).toContainText('Latest instruction')
      await expect(c.getByTestId('conductor-details-report')).not.toContainText(CONDUCTOR_SENT)
      await expect(c.getByTestId('conductor-details-steps').locator('li')).toHaveCount(5)
      // Opened, the message is there in full (not cut at 140).
      await instr.locator('summary').click()
      expect((await text(instr.locator('.cx-report'))).length).toBeGreaterThan(300)
      await crop(rewound, 'instructed-expanded-instruction-open')
      // The slot wait: what, how many ahead, since when, and Run now beside it.
      // Expanded, the slot wait is said once: in the details, not also on the card's row.
      await expect(card(waiting).getByTestId('conductor-slot')).toHaveCount(0)
      const w = card(waiting).getByTestId('conductor-details-wait')
      await expect(w).toContainText(/Tests, waiting for a build slot · \d+ ahead|· next/)
      await expect(w.getByTestId('conductor-details-run-now')).toBeVisible()
      // The long report whole, in a box that scrolls.
      const box = card(long).getByTestId('conductor-details-report').locator('.cx-report')
      const m = await box.evaluate((e) => ({
        sh: e.scrollHeight,
        ch: e.clientHeight,
        n: e.textContent!.length
      }))
      expect(m.n).toBeGreaterThan(4000)
      expect(m.sh).toBeGreaterThan(m.ch)
    }
  } finally {
    await app.close()
    rmSync(fake, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
    rmSync(data, { recursive: true, force: true })
  }
})
