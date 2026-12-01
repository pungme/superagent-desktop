import { test, expect, _electron as electron, type Page, type Locator } from '@playwright/test'
import { join } from 'path'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * A Needs you card's question folded "for now" (2026-12-01), on a COPY of the user's real stores
 * (COVE_PERF_DATA = a folder with copies of cove.db and transcripts.sqlite; cloned again here, so
 * the folder is never written). The project FOLD_PROJECT (wepush) with every agent open (17+), one
 * running, and agent #FOLD_TICKET (143) asking its real question:
 *  - open: the question with its options and a ^ fold button; folded: one "Asks you: …" line with
 *    Answer, the card still Needs you, nothing sent or set aside;
 *  - the fold survives a restart; → / ← on the card open and fold it; the card's ⌄ opens it;
 *  - a NEW question from that agent opens out again.
 * FOLD_SHOTS=<folder> saves 2x crops of the card (open / folded) and the list, light and dark.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.FOLD_SHOTS
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const PROJECT = process.env.FOLD_PROJECT ?? 'wepush'
const TICKET = Number(process.env.FOLD_TICKET ?? 143)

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

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and FOLD_SHOTS')

test('real data: a Needs you question folds to one line and opens again', async () => {
  test.setTimeout(400_000)
  mkdirSync(OUT!, { recursive: true })
  const fake = mkdtempSync(join(tmpdir(), 'cove-fold-fake-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-fold-home-'))
  const data = mkdtempSync(join(tmpdir(), 'cove-fold-data-'))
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
  const id = sql(
    `SELECT id FROM chats WHERE conductorParentId = '${main}' AND ticketNumber = ${TICKET}`
  )
  expect(id, `#${TICKET} in ${PROJECT}`).not.toBe('')
  // The clone only: every agent open, so the list is long (17+).
  sql(`UPDATE chats SET conductorClosedAt = NULL WHERE conductorParentId = '${main}'`)
  const running = sql(
    `SELECT id FROM chats WHERE conductorParentId='${main}' AND id <> '${id}' ORDER BY updatedAt DESC LIMIT 1`
  )

  const launch = async (): Promise<{
    app: Awaited<ReturnType<typeof electron.launch>>
    page: Page
  }> => {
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
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    return { app, page }
  }
  const openList = async (page: Page): Promise<Locator> => {
    await page
      .getByTestId('sidebar-conductor-row')
      .filter({ hasText: PROJECT })
      .first()
      .locator('.sidebar-conductor-name')
      .click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    const card = panel.locator(`[data-testid=conductor-session][data-chat="${id}"]`)
    await expect(card).toBeVisible({ timeout: 30_000 })
    await card.scrollIntoViewIfNeeded()
    await page.waitForTimeout(1200)
    return card
  }
  const shots = async (page: Page, name: string, el: Locator): Promise<void> => {
    for (const t of ['light', 'dark'] as const) {
      await page.evaluate((x) => document.documentElement.setAttribute('data-theme', x), t)
      await page.mouse.move(2, 2)
      await page.waitForTimeout(400)
      writeFileSync(join(OUT!, `${name}-${t}.png`), await el.screenshot())
      writeFileSync(join(OUT!, `list-${name}-${t}.png`), await page.screenshot())
    }
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
  }
  const needsYou = async (page: Page): Promise<number> =>
    page.evaluate(
      async (ws) =>
        (await window.cove.conductorGet(ws))!.sessions.filter((s) => s.state === 'needs-you')
          .length,
      wsId
    )

  let { app, page } = await launch()
  try {
    await page.evaluate((c) => window.cove.conductorSend(c, 'go on'), running)
    let card = await openList(page)
    const st = await page.evaluate(
      async (ws) => (await window.cove.conductorGet(ws))!.sessions,
      wsId
    )
    const me = st.find((s) => s.chatId === id)!
    console.log(
      'AGENTS',
      st.filter((s) => s.status !== 'closed').length,
      'working',
      st.filter((s) => s.state === 'working').length,
      'Q',
      me.ask?.question
    )
    expect(me.state).toBe('needs-you')
    expect(me.ask).toBeTruthy()
    const before = await needsYou(page)

    // Open, as the person saw it.
    await expect(card.getByTestId('conductor-card-ask')).toBeVisible()
    const openH = (await card.boundingBox())!.height
    await shots(page, 'card-open', card)

    // Fold: one line, Answer, still Needs you, nothing sent or set aside.
    await card.getByTestId('conductor-ask-fold').click()
    const line = card.getByTestId('conductor-ask-folded')
    await expect(line).toBeVisible()
    await expect(line).toContainText('Asks you:')
    await expect(line).toContainText('Answer')
    await expect(card.getByTestId('conductor-card-ask')).toHaveCount(0)
    await expect(card).toHaveAttribute('data-state', 'needs-you')
    await expect(card.getByTestId('conductor-ask-aside')).toHaveCount(0)
    await expect(card.getByTestId('conductor-sent')).toHaveCount(0)
    await page.waitForTimeout(600)
    const foldH = (await card.boundingBox())!.height
    console.log('HEIGHT open', openH, 'folded', foldH)
    expect(foldH).toBeLessThan(openH / 2)
    expect(await needsYou(page)).toBe(before)
    await shots(page, 'card-folded', card)

    // → on the card opens it, ← folds it again (the focus follows the control).
    await line.focus()
    await page.keyboard.press('ArrowRight')
    await expect(card.getByTestId('conductor-card-ask')).toBeVisible()
    await page.keyboard.press('ArrowLeft')
    await expect(card.getByTestId('conductor-ask-folded')).toBeVisible()
    // The card's ⌄ opens it too; fold again for the restart.
    await card.hover()
    await card.locator('.cr-actions .cr-act').first().click()
    await expect(card.getByTestId('conductor-card-ask')).toBeVisible()
    await card.getByTestId('conductor-ask-fold').click()
    await expect(card.getByTestId('conductor-ask-folded')).toBeVisible()

    // A restart keeps it folded.
    await app.close()
    ;({ app, page } = await launch())
    card = await openList(page)
    await expect(card.getByTestId('conductor-ask-folded')).toBeVisible()
    await expect(card).toHaveAttribute('data-state', 'needs-you')

    // A new question from that agent opens out again (written into the clone, as its newest words).
    const seq = Number(sql(`SELECT IFNULL(MAX(seq),0)+1 FROM chat_events WHERE chatId='${id}'`))
    const ask = [
      'One more thing.',
      '',
      '```ask',
      JSON.stringify({
        question: 'Tag rc2 from test now?',
        options: [{ label: 'Yes, tag it' }, { label: 'Not yet' }]
      }),
      '```'
    ].join('\n')
    const d = JSON.stringify({ kind: 'assistant', text: ask }).replace(/'/g, "''")
    await app.close()
    sql(
      `INSERT INTO chat_events(chatId,seq,ts,kind,data) VALUES('${id}',${seq},${Date.now()},'assistant','${d}')`
    )
    ;({ app, page } = await launch())
    card = await openList(page)
    await expect(card.getByTestId('conductor-card-ask')).toContainText('Tag rc2 from test now?')
    await expect(card.getByTestId('conductor-ask-folded')).toHaveCount(0)
  } finally {
    await app.close().catch(() => undefined)
    for (const dir of [fake, home, data]) rmSync(dir, { recursive: true, force: true })
  }
})
