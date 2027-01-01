import { test, expect, _electron as electron, type Locator, type Page } from '@playwright/test'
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
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

/**
 * One question wherever it shows (2026-11-30: "if i answer something on the right side, it should
 * also update on conductor that i have selected an option"). An agent asks; the Conductor relays the
 * question into Main's chat. Answering it on the agent's card turns Main's copy into the answered
 * look (one line, "You chose: …"), the stale copy cannot send a second answer, and that holds after a
 * restart. While it is open, Main's copy only points to the card (2026-12-30): one question, one place. SHOT=<folder> saves light and dark pictures.
 */
const q = (s: string): string => `'${s.replace(/'/g, "''")}'`
const ev = (chat: string, seq: number, kind: string, d: object): string =>
  `INSERT INTO chat_events(chatId,seq,ts,kind,data) VALUES(${q(chat)},${seq},${Date.now() - 60_000 + seq},${q(kind)},${q(JSON.stringify({ kind, ...d }))});`
const sql = (db: string, text: string): void => {
  execFileSync('/usr/bin/sqlite3', [db], { input: text })
}

const OPTIONS = [
  { label: 'Yes, merge and deploy', hint: 'Front end only, one heading removed' },
  { label: 'Not yet', hint: 'Keep it on the branch preview' }
]
const QUESTION =
  "Merge advertiser PR #132 (Top pick box without the 'Why Top pick?' heading)? Merging to main deploys advertiser.wepush.com."
const ASK = '```ask\n' + JSON.stringify({ question: QUESTION, options: OPTIONS }) + '\n```'
const REPLY = `The heading is gone in PR #132. It isn't live yet.\n\n${ASK}`
// Main's relay, as in the screenshot: "#N Title: question", same options. The second one also
// carries the "agent" field the prompt now asks for.
const relay = (withAgent: boolean): string =>
  'The merge question for #101 is open:\n\n```ask\n' +
  JSON.stringify({
    question: `#101 Recommendation score badge: ${QUESTION}`,
    ...(withAgent ? { agent: 101 } : {}),
    options: OPTIONS
  }) +
  '\n```'

const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-' + Math.random(), model: 'claude-opus-5-5', tools: [] })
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
    const reply = text.includes('RELAY TWO') ? ${JSON.stringify(relay(true))}
      : text.includes('RELAY ONE') ? ${JSON.stringify(relay(false))}
      : text.includes('ASK AGAIN') ? ${JSON.stringify(REPLY)}
      : 'Noted, going ahead.'
    out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: reply }] } })
    out({ type: 'result', subtype: 'success', is_error: false, result: 'done' })
  }
})
`

const settled0 = (p: Page): Locator => p.locator('.easy-msg [data-testid="decision-moved-done"]')

/** Each message the stand-in got, in order. */
const said = (log: string): string[] =>
  existsSync(log)
    ? readFileSync(log, 'utf8')
        .split('\n---\n')
        .map((s) => s.trim())
        .filter(Boolean)
    : []

test('an ask answered on the card settles the Conductor copy; the copy answers the agent once', async () => {
  test.setTimeout(240_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-asksync-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-asksync-proj-'))
  const fake = mkdtempSync(join(tmpdir(), 'cove-asksync-cli-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-asksync-home-'))
  const log = join(fake, 'messages.log')
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  writeFileSync(join(proj, 'README.md'), '# demo\n')
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const launch = (withFake: boolean): ReturnType<typeof electron.launch> =>
    electron.launch({
      args: [join(__dirname, '..', 'out', 'main', 'index.js')],
      env: {
        ...process.env,
        COVE_USER_DATA: data,
        COVE_E2E_PROJECT: proj,
        ...(withFake
          ? { COVE_E2E_CLAUDE_BIN: join(fake, 'claude'), FAKE_LOG: log, HOME: home }
          : {}),
        NODE_ENV: 'production'
      }
    })
  const open = async (p: Page): Promise<void> => {
    await p.waitForLoadState('domcontentloaded')
    await p.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await p.setViewportSize({ width: 1440, height: 900 })
    await p.reload()
    await p.waitForSelector('.sidebar', { timeout: 20_000 })
    await p.getByTestId('sidebar-conductor-row').first().locator('.sidebar-conductor-name').click()
  }
  let app = await launch(false)
  try {
    let page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => localStorage.setItem('cove.onboarded', '1'))
    const made = await page.evaluate(async () => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === 'e2e-project')!
      const id = await window.cove.chatCreate(w.id)
      await window.cove.chatUpdate(id, { title: 'Recommendation score badge' })
      const st = await window.cove.conductorEnable(w.id, [id])
      return { id, ws: w.id, main: st!.chatId }
    })
    await page.waitForTimeout(500)
    await app.close()
    sql(
      join(data, 'cove.db'),
      [
        'BEGIN;',
        ev(made.id, 1, 'user', { text: 'Remove the Why Top pick heading in the advertiser app.' }),
        ev(made.id, 2, 'assistant', { text: REPLY }),
        'COMMIT;'
      ].join('\n')
    )

    app = await launch(true)
    page = await app.firstWindow()
    await open(page)
    const shot = async (name: string): Promise<void> => {
      if (!process.env.SHOT) return
      mkdirSync(process.env.SHOT, { recursive: true })
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
        await page.waitForTimeout(300)
        await page.screenshot({ path: join(process.env.SHOT, `asksync-${name}-${theme}.png`) })
      }
      await page.evaluate(() => document.documentElement.removeAttribute('data-theme'))
    }

    // The card asks; Main relays the same question into its chat.
    const card = page.getByTestId('conductor-card-ask')
    await expect(card).toBeVisible({ timeout: 20_000 })
    const composer = page.locator('textarea.easy-input').first()
    await composer.fill('RELAY ONE please')
    await composer.press('Enter')
    const moved = page.locator('.easy-msg [data-testid="decision-moved"]')
    await expect(moved.getByRole('button', { name: 'Decide' })).toBeVisible({ timeout: 20_000 })
    // One question, one place: not counted twice, no options anywhere else.
    await expect(page.getByTestId('approval-strip-more')).toHaveCount(0)
    await expect(page.getByRole('button', { name: /Yes, merge and deploy/ })).toHaveCount(1)
    await shot('before')

    // Answer on the card (the right side).
    const before = said(log).length
    await page.waitForTimeout(800) // a card that just came takes no answer
    await card.getByRole('button', { name: /Yes, merge and deploy/ }).click()
    await expect.poll(() => said(log).slice(before)).toContain('Yes, merge and deploy')

    // Main's copy is the same question: answered, the pick marked, nothing to click.
    const settled = page.locator('.easy-msg [data-testid="decision-moved-done"]')
    await expect(settled).toHaveText(/You chose: Yes, merge and deploy/, { timeout: 15_000 })
    await expect(settled.getByRole('button')).toHaveCount(0)
    await shot('answered-on-card')

    // The stale copy can never send a second answer, even asked directly.
    const sent = said(log).length
    const again = await page.evaluate(
      ({ main, spec }) =>
        window.cove.asksAnswer({ chatId: main, at: Date.now(), spec }, 'Not yet', { via: 'chat' }),
      {
        main: made.main,
        spec: { question: `#101 Recommendation score badge: ${QUESTION}`, options: OPTIONS }
      }
    )
    expect(again.ok).toBe(false)
    await page.waitForTimeout(1500)
    expect(said(log).slice(sent)).not.toContain('Not yet')

    // After a restart the copy is still answered.
    await app.close()
    app = await launch(true)
    page = await app.firstWindow()
    await open(page)
    await expect(settled0(page)).toHaveText(/You chose: Yes, merge and deploy/, { timeout: 20_000 })

    // The agent asks again, Main relays it (with "agent": 101): still one question. "Decide" on Main's
    // copy leads to the card, and the pick goes straight to the agent, not to Main.
    const again2 = await page.evaluate(
      (id) => window.cove.conductorSend(id, 'ASK AGAIN please'),
      made.id
    )
    expect(again2.ok).toBe(true)
    await expect(page.getByTestId('conductor-card-ask')).toBeVisible({ timeout: 20_000 })
    const composer2 = page.locator('textarea.easy-input').first()
    await composer2.fill('RELAY TWO please')
    await composer2.press('Enter')
    const again3 = page.locator('.easy-msg [data-testid="decision-moved"]').last()
    await expect(again3).toBeVisible({ timeout: 20_000 })
    await again3.getByRole('button', { name: 'Decide' }).click()
    const live = page.getByTestId('conductor-card-ask')
    await page.waitForTimeout(800)
    const mark = said(log).length
    await live.getByRole('button', { name: /Not yet/ }).click()
    await expect.poll(() => said(log).slice(mark)).toContain('Not yet')
    // Main got no message for it (it would have relayed a second answer).
    await page.waitForTimeout(1500)
    expect(
      said(log)
        .slice(mark)
        // A notice that an agent went idle quotes its question; it is no answer. The state block may stand before it.
        .filter((m) => m.includes('Not yet') && !/^(?:\[Conductor state, as of this message\][\s\S]*?\n)?\[Superagent\] The session "[^"]*" went idle/.test(m))
    ).toEqual(['Not yet'])
    await expect(page.getByTestId('conductor-card-ask')).toHaveCount(0, { timeout: 15_000 })
    await expect(settled0(page).last()).toHaveText(/You chose: Not yet/)
    await shot('answered-on-copy')
  } finally {
    await app.close().catch(() => undefined)
    for (const d of [data, proj, fake, home]) rmSync(d, { recursive: true, force: true })
  }
})
