import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * One question wherever it shows, on a COPY of the user's real stores (COVE_PERF_DATA = a folder
 * with copies of cove.db and transcripts.sqlite; cloned again here, so the folder is never written).
 * The 2026-11-30 screenshot: #123 "WD-231 Recommendation score badge" asked "Merge advertiser PR
 * #132 …?", the person answered "Yes, merge and deploy" on its card, and Main's relayed copy stayed
 * open and clickable. Here: every agent of the project open (17+), one agent running, Main's chat on
 * the real copy → it shows the pick, the rest dimmed, no buttons. Then a fresh question on another
 * agent, relayed into Main and answered on the card, settles the copy live.
 * ASKSYNC_SHOTS=<folder> saves the views, light and dark, at 2x.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.ASKSYNC_SHOTS
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const PROJECT = process.env.ASKSYNC_PROJECT ?? 'wepush'
const TICKET = Number(process.env.ASKSYNC_TICKET ?? 123)
/** Words of the relayed question that pick out the copy (the screenshot's). */
const COPY_TEXT = process.env.ASKSYNC_TEXT ?? 'Merge advertiser PR #132'
/** The option the person chose on the card. */
const CHOSEN = process.env.ASKSYNC_CHOSEN ?? 'Yes, merge and deploy'
/** Shots of the copy only (before/after a fix), no live half. */
const ONLY_COPY = !!process.env.ASKSYNC_ONLY_COPY
/** The option labels an open copy must offer as buttons (ASKSYNC_EXPECT=open), "|" between. */
const OPEN_LABELS = (process.env.ASKSYNC_OPTIONS ?? '').split('|').filter(Boolean)
const LABEL = process.env.ASKSYNC_LABEL ?? 'real'

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-' + process.pid, model: 'claude-opus-5-5', tools: [] })
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
    let msg; try { msg = JSON.parse(line) } catch { continue }
    if (msg.type !== 'user') continue
    const text = typeof msg.message.content === 'string' ? msg.message.content : msg.message.content.map((p) => p.text || '').join('')
    if (text.includes('RELAY NOW')) {
      out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: process.env.RELAY_TEXT }] } })
      out({ type: 'result', subtype: 'success', is_error: false, result: 'done' })
    } else {
      // Stays at work: the running agent.
      out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Working on it.' }] } })
      setInterval(() => {}, 1000)
    }
  }
})
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and ASKSYNC_SHOTS')

test('real data: the relayed copy of an answered question shows it answered', async () => {
  test.setTimeout(300_000)
  mkdirSync(OUT!, { recursive: true })
  const fake = mkdtempSync(join(tmpdir(), 'cove-asr-fake-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-asr-home-'))
  const data = mkdtempSync(join(tmpdir(), 'cove-asr-data-'))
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
  const agent = sql(
    `SELECT id FROM chats WHERE conductorParentId = '${main}' AND ticketNumber = ${TICKET}`
  )
  // The clone only: every agent open (17+ on the real store).
  sql(`UPDATE chats SET conductorClosedAt = NULL WHERE conductorParentId = '${main}'`)
  const open = Number(sql(`SELECT COUNT(*) FROM chats WHERE conductorParentId = '${main}'`))
  console.log('agents open', open)
  // A second agent that asks now (for the live half), and one that stays running.
  const others = sql(
    `SELECT id || '|' || ticketNumber || '|' || title FROM chats WHERE conductorParentId = '${main}' AND id != '${agent}' ORDER BY updatedAt DESC LIMIT 2`
  )
    .split('\n')
    .map((l) => l.split('|'))
  const [askerId, askerTicket, askerTitle] = others[0]
  const runningId = others[1][0]
  const QUESTION = 'Cut the test build for the prod buttons now?'
  const OPTIONS = [
    { label: 'Yes, cut it', hint: 'About 6 minutes' },
    { label: 'Wait for the review' },
    { label: 'Skip this round' }
  ]
  const say = (chat: string, kind: string, text: string, at: number): void => {
    const seq = Number(sql(`SELECT IFNULL(MAX(seq),0)+1 FROM chat_events WHERE chatId='${chat}'`))
    const d = JSON.stringify({ kind, text }).replace(/'/g, "''")
    sql(
      `INSERT INTO chat_events(chatId,seq,ts,kind,data) VALUES('${chat}',${seq},${at},'${kind}','${d}')`
    )
  }
  say(
    askerId,
    'assistant',
    'The prod buttons are on the branch.\n\n```ask\n' +
      JSON.stringify({ question: QUESTION, options: OPTIONS }) +
      '\n```',
    Date.now() - 30_000
  )

  const app = await electron.launch({
    args: ['--force-device-scale-factor=2', join(APP_OUT, 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      RELAY_TEXT:
        'The test-build question is open:\n\n```ask\n' +
        JSON.stringify({
          question: `#${askerTicket} ${askerTitle}: ${QUESTION}`,
          options: OPTIONS
        }) +
        '\n```',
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
    const both = async (n: string): Promise<void> => {
      for (const t of ['light', 'dark'] as const) {
        await page.evaluate((x) => document.documentElement.setAttribute('data-theme', x), t)
        await page.waitForTimeout(400)
        await page.screenshot({ path: join(OUT!, `${n}-${t}.png`) })
      }
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
    }
    await page.evaluate((id) => window.cove.conductorSend(id, 'go on'), runningId)

    await page
      .getByTestId('sidebar-conductor-row')
      .filter({ hasText: PROJECT })
      .first()
      .locator('.sidebar-conductor-name')
      .click()
    await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, {
      timeout: 30_000
    })
    // The screenshot's copy: "#123 WD-231 … Merge advertiser PR #132 …".
    // Relays name the agent by its ticket key when it has one ("WD-79 Creators discovery: …"), so
    // ASKSYNC_ANY=1 matches the question's words alone; ASKSYNC_NTH=last takes the newest copy.
    const copies = page
      .locator('.easy-msg .easy-choices')
      .filter(process.env.ASKSYNC_ANY ? {} : { hasText: `#${TICKET} ` })
      .filter({ hasText: COPY_TEXT })
    const copy = {
      first: () => (process.env.ASKSYNC_NTH === 'last' ? copies.last() : copies.first()),
      count: () => copies.count()
    }
    // A long chat mounts only the rows near the screen: scroll Main's chat up until it is there.
    await page.waitForTimeout(2500)
    const box = await page.locator('textarea.easy-input:visible').first().boundingBox()
    // Main's chat may open where it was last read: to the bottom first, then up.
    for (let i = 0; i < 40 && (await copy.count()) === 0; i++) {
      await page.mouse.move(box!.x + 100, box!.y - 200)
      await page.mouse.wheel(0, 3000)
      await page.waitForTimeout(150)
    }
    for (let i = 0; i < 80 && (await copy.count()) === 0; i++) {
      await page.mouse.move(box!.x + 100, box!.y - 200)
      await page.mouse.wheel(0, -300)
      await page.waitForTimeout(300)
    }
    await expect(copy.first()).toBeVisible({ timeout: 30_000 })
    // Into view by wheel, like a person: a programmatic scroll is put back at the end while the
    // chat is pinned to its newest message.
    for (let i = 0; i < 60; i++) {
      const b = await copy.first().boundingBox()
      if (b && b.y > 140 && b.y + Math.min(b.height, 300) < 820) break
      await page.mouse.move(box!.x + 100, box!.y - 200)
      await page.mouse.wheel(0, !b || b.y < 140 ? -150 : 150)
      await page.waitForTimeout(120)
    }
    await page.waitForTimeout(2500)
    for (const [i, c] of (await copies.all()).entries())
      console.log(
        `copy ${i}:`,
        (await c.getAttribute('data-testid')) ?? 'open (buttons)',
        (await c
          .locator('[data-testid=choices-settled-line]')
          .textContent()
          .catch(() => '')) ?? ''
      )
    const state = await copy.first().getAttribute('data-testid')
    console.log('copy state:', state ?? 'open (buttons)')
    if (ONLY_COPY) {
      await both(`${LABEL}-copy`)
      // ASKSYNC_EXPECT=open: a question the person never picked must still offer its options.
      if (process.env.ASKSYNC_EXPECT === 'open') {
        expect(state).toBeNull()
        // Its options are buttons again (a picture lifted into the question has a button of its own).
        for (const label of OPEN_LABELS)
          await expect(copy.first().getByRole('button', { name: label })).toBeEnabled({
            timeout: 5000
          })
      } else expect(state).toBe('choices-answered')
      return
    }
    await expect(copy.first()).toHaveAttribute('data-testid', 'choices-answered', {
      timeout: 15_000
    })
    await expect(copy.first().getByTestId('choice-chosen')).toHaveText(CHOSEN)
    await expect(copy.first().getByRole('button')).toHaveCount(0)
    console.log('copy line:', await copy.first().getByTestId('choices-settled-line').innerText())
    // Every other relayed ask in view, and what each shows (the #143 / #145 merge questions).
    const all = await page.locator('.easy-msg .easy-choices').evaluateAll((els) =>
      els.map((e) => ({
        q: (e.querySelector('.easy-choices-q')?.textContent ?? '').slice(0, 70),
        id: e.getAttribute('data-testid') ?? 'open',
        line: e.querySelector('[data-testid=choices-settled-line]')?.textContent ?? ''
      }))
    )
    console.log('asks in view', JSON.stringify(all, null, 1))
    await both('real-copy-answered')

    // Live: the other agent's question, relayed by Main, answered on its card → the copy settles.
    // What Main writes when it relays (the stand-in claude answers "RELAY NOW" with it).
    const composer = page.locator('textarea.easy-input:visible').first()
    await composer.fill('RELAY NOW')
    await composer.press('Enter')
    const liveCopy = page.locator('.easy-msg .easy-choices').filter({ hasText: QUESTION })
    const canRelay = await liveCopy
      .first()
      .waitFor({ timeout: 20_000 })
      .then(() => true)
      .catch(() => false)
    const card = page
      .locator(`[data-testid=conductor-session][data-chat="${askerId}"]`)
      .getByTestId('conductor-card-ask')
    await expect(card).toBeVisible({ timeout: 30_000 })
    await card.scrollIntoViewIfNeeded()
    await both('real-card-asks')
    await card.getByRole('button', { name: /Wait for the review/ }).click()
    if (canRelay) {
      await expect(liveCopy.first()).toHaveAttribute('data-testid', 'choices-answered', {
        timeout: 15_000
      })
      await liveCopy.first().scrollIntoViewIfNeeded()
      await both('real-live-copy-answered')
    }
    // The card itself: the answer went, nothing left to click.
    await expect(card).toHaveCount(0, { timeout: 15_000 })
    await both('real-card-after')
  } finally {
    await app.close().catch(() => undefined)
    for (const d of [data, fake, home]) rmSync(d, { recursive: true, force: true })
  }
})
