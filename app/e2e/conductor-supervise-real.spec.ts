import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  chmodSync,
  rmSync
} from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * 2026-12-11, "the conductor doesnt do its job": #243's mail send died at 01:55 and nobody said a
 * word until the person asked at 08:45. On a CLONE of the real stores (COVE_PERF_DATA, cloned
 * again with `cp -c`; the clone is rewound here so #243's last report is hours old, as it was)
 * the Conductor must now notice by itself: no event, no question, only the clock.
 *
 * Main is a stand-in `claude` that logs what it is sent and answers a stalled-work notice the way
 * the prompt tells it to; it does not call tools (that is the model's part, not Superagent's).
 * SUP_SHOTS=<folder> saves light and dark; SUP_PROJECT / SUP_TICKET pick the project and agent.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.SUP_SHOTS
const PROJECT = process.env.SUP_PROJECT ?? 'mff-landingpage'
const TICKET = Number(process.env.SUP_TICKET ?? 243)
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) { console.log('Header'); process.exit(0) }
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-sup', model: 'claude-opus-5-5', tools: [] })
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
    let msg; try { msg = JSON.parse(line) } catch { continue }
    if (msg.type !== 'user') continue
    const text = typeof msg.message.content === 'string' ? msg.message.content : msg.message.content.map((p) => p.text || '').join('')
    fs.appendFileSync(process.env.FAKE_LOG, text + '\\n---\\n')
    const say = (t) => out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: t }] } })
    if (text.includes('[Superagent] stalled:')) say('The send for the thank-you mail went quiet and had stopped. I am restarting it now and will tell you when it runs again.')
    else say('[quiet]')
    out({ type: 'result', subtype: 'success', is_error: false, result: 'done' })
  }
})
`

test.skip(!DATA, 'set COVE_PERF_DATA')

test('real data: a send that died in the night is noticed by the clock, not by the person asking', async () => {
  test.setTimeout(400_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-sup-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const log = join(fake, 'messages.log')
  const data = mkdtempSync(join(tmpdir(), 'cove-sup-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  // Rewind the clone: the agent's last report is 7 hours old (the send died at 01:55, it is 08:50).
  const q = (sql: string): string =>
    execFileSync('sqlite3', [join(data, 'cove.db'), sql])
      .toString()
      .trim()
  const ws = q(
    `select id from workspaces where name = '${PROJECT.replace(/'/g, '')}' and conductorChatId is not null`
  )
  expect(ws, `project ${PROJECT} has a Conductor in the copy`).not.toBe('')
  const agent = q(
    `select id from chats where ticketNumber = ${TICKET} and conductorClosedAt is null and conductorParentId = (select conductorChatId from workspaces where id = '${ws}')`
  )
  expect(agent, `#${TICKET} is open in the copy`).not.toBe('')
  q(`update chats set updatedAt = updatedAt - ${7 * 3_600_000} where id = '${agent}'`)
  console.log(
    `SUP state of #${TICKET}: ${q(`select conductorState || ' | ' || coalesce(conductorStateWhy,'') from chats where id='${agent}'`)}`
  )

  const app = await electron.launch({
    args: [join(APP_OUT, 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      COVE_E2E_WATCH_MS: '2000',
      FAKE_LOG: log,
      NODE_ENV: 'production'
    }
  })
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
    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, {
      timeout: 30_000
    })

    // Nobody asks. After the start-up grace (90 s) the watcher tells Main on its own.
    const stalled = (): string =>
      existsSync(log)
        ? readFileSync(log, 'utf8')
            .split('---\n')
            .filter((m) => m.includes('[Superagent] stalled:'))
            .join('\n')
        : ''
    await expect
      .poll(() => stalled().includes(`#${TICKET} `), { timeout: 180_000, intervals: [2000] })
      .toBe(true)
    const msg = stalled()
    console.log(`SUP Main was sent:\n${msg}`)
    expect(msg).toMatch(new RegExp(`#${TICKET} ".+": silent for \\d+ h`))
    expect(msg).toContain('conductor_inspect_session')

    // Said once for that level, not every tick.
    const count = (): number => stalled().split('[Superagent] stalled:').length - 1
    const first = count()
    await page.waitForTimeout(8_000)
    expect(count()).toBe(first)

    // The chat shows ONE quiet line in the Conductor's voice, then Main's answer.
    const note = page.locator('[data-testid="system-notice"][data-kind="stalled-work"]')
    await expect(note.first()).toBeVisible({ timeout: 30_000 })
    await expect(note.first()).toContainText(/went quiet/i)
    await expect(page.locator('.easy-user', { hasText: '[Superagent] stalled' })).toHaveCount(0)
    await page.waitForTimeout(3_000)

    if (OUT) {
      mkdirSync(OUT, { recursive: true })
      const scroller = page.locator('.easy-scroll:visible').first()
      await scroller.evaluate((el) => (el.scrollTop = el.scrollHeight))
      for (const dark of [false, true]) {
        await page.evaluate(
          (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
          dark
        )
        await page.waitForTimeout(500)
        await page.screenshot({
          path: join(OUT, `supervise-noticed-${dark ? 'dark' : 'light'}.png`)
        })
      }
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
    }
  } finally {
    await app.close()
    for (const d of [data, fake]) rmSync(d, { recursive: true, force: true })
  }
})
