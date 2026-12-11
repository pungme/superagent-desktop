import { test, expect, _electron as electron, type Locator } from '@playwright/test'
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
 * Needs you = a request with choices, answered on the card (2026-11-30). Four agents of one
 * project, as the Conductor list shows them:
 *  - an ask block (question, options, a next line): amber, the options and "Other…" on the card;
 *  - a question in plain text only: NOT amber, no buttons, its words are just its summary;
 *  - a permission prompt (a real one, through the app's permission tool): Allow / Deny on the card;
 *  - a finished report that merely mentions "your go": Done.
 * Answering (an option, Other…, Allow) sends it to the agent and the card leaves Needs you at once
 * with "Sent: …". SHOT=<folder> saves light and dark pictures.
 */
const q = (s: string): string => `'${s.replace(/'/g, "''")}'`
const ev = (chat: string, seq: number, kind: string, d: object): string =>
  `INSERT INTO chat_events(chatId,seq,ts,kind,data) VALUES(${q(chat)},${seq},${Date.now() + seq},${q(kind)},${q(JSON.stringify({ kind, ...d }))});`
const sql = (db: string, text: string): void => {
  execFileSync('/usr/bin/sqlite3', [db], { input: text })
}

const ASK =
  '```ask\n{"question": "Run the capture pass on all 17 screens?", "next": "After you choose, it runs the capture pass and posts the screenshots here.", "multiple": false, "options": [{"label": "Yes, run it", "hint": "About 4 minutes"}, {"label": "Only the 5 changed screens"}]}\n```'
const REPLIES = {
  ask: `The flow is built and the code is on the branch.\n\n${ASK}`,
  text: 'The thresholds are in.\n\nShall I start building the badge now?',
  done: 'The fix is pushed to main as 4fa59ca. Nothing was released; TestFlight still needs your go.'
}

const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-w', model: 'claude-opus-5-5', tools: [] })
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
    out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Noted, carrying on.' }] } })
    out({ type: 'result', subtype: 'success', is_error: false, result: 'done' })
  }
})
`


/**
 * #293 (2026-12-11): "i answered it by typing and its still there". An ask card closes when the
 * person types ANY message in the agent's chat (their own words, a question back), as well as on
 * a click. Three agents ask; one is answered by typing words, one by typing a question back, one
 * is left alone and stays Needs you. The phone reads the same state (`conductorGet`).
 * SHOT=<folder> saves light and dark pictures before and after.
 */
const ASK2 = (n: string): string =>
  `Done. I should have tried your Brave browser sooner.\n\n\`\`\`ask\n{"question": "Can you delete the test row ${n} in Admin → Subscribers?", "next": "Once you confirm it's gone, I close this task.", "multiple": false, "options": [{"label": "Deleted it", "hint": "Test row removed, task can close"}, {"label": "Not yet", "hint": "I'll leave it open"}]}\n\`\`\``

test('typing a reply closes the ask card', async () => {
  test.setTimeout(180_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-typed-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-typed-proj-'))
  const fake = mkdtempSync(join(tmpdir(), 'cove-typed-cli-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-typed-home-'))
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
  let app = await launch(false)
  try {
    let page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => localStorage.setItem('cove.onboarded', '1'))
    const made = await page.evaluate(async () => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === 'e2e-project')!
      const ids: Record<string, string> = {}
      for (const [k, title] of [
        ['words', 'Newsletter sign-up test'],
        ['back', 'Digest layout'],
        ['open', 'Export check']
      ]) {
        ids[k] = await window.cove.chatCreate(w.id)
        await window.cove.chatUpdate(ids[k], { title })
      }
      await window.cove.conductorEnable(w.id, Object.values(ids))
      return { ids, ws: w.id }
    })
    await page.waitForTimeout(500)
    await app.close()
    sql(
      join(data, 'cove.db'),
      [
        'BEGIN;',
        ...(['words', 'back', 'open'] as const).flatMap((k, i) => [
          ev(made.ids[k], 1, 'user', { text: 'Run it' }),
          ev(made.ids[k], 2, 'assistant', { text: ASK2(`row-${i}@example.com`) })
        ]),
        'COMMIT;'
      ].join('\n')
    )
    app = await launch(true)
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 20_000 })
    const shot = async (name: string): Promise<void> => {
      if (!process.env.SHOT) return
      mkdirSync(process.env.SHOT, { recursive: true })
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
        await page.waitForTimeout(300)
        await page.screenshot({ path: join(process.env.SHOT, `typed-${name}-${theme}.png`) })
      }
    }
    await page
      .getByTestId('sidebar-conductor-row')
      .first()
      .locator('.sidebar-conductor-name')
      .click()
    const card = (id: string): Locator =>
      page.locator(`[data-testid=conductor-session][data-chat="${id}"]`)
    for (const k of ['words', 'back', 'open'] as const) {
      await expect(card(made.ids[k])).toHaveAttribute('data-state', 'needs-you', {
        timeout: 15_000
      })
    }
    await shot('before')

    const typeIn = async (id: string, text: string): Promise<void> => {
      await page.locator(`.cr[data-chat="${id}"] .cr-open`).click()
      const input = page.getByTestId('agent-docked-chat').locator('textarea.easy-input')
      await input.fill(text)
      await input.press('Enter')
      await expect.poll(() => (existsSync(log) ? readFileSync(log, 'utf8') : '')).toContain(text)
      await page
        .locator('.cd-view:not(.cd-out)')
        .getByTestId('conductor-inspector-back')
        .click()
    }
    await typeIn(made.ids.words, 'I deleted it myself, all gone')
    await typeIn(made.ids.back, 'which digest do you mean')

    await expect(card(made.ids.words)).not.toHaveAttribute('data-state', 'needs-you', {
      timeout: 8000
    })
    await expect(card(made.ids.back)).not.toHaveAttribute('data-state', 'needs-you', {
      timeout: 8000
    })
    await expect(card(made.ids.words).getByTestId('conductor-card-ask')).toHaveCount(0)
    // Untouched: still asking.
    await expect(card(made.ids.open)).toHaveAttribute('data-state', 'needs-you')
    // The phone reads the same state from the Mac.
    const sessions = await page.evaluate(
      async (w) => (await window.cove.conductorGet(w))!.sessions,
      made.ws
    )
    const by = (id: string): (typeof sessions)[number] => sessions.find((x) => x.chatId === id)!
    expect(by(made.ids.words).ask).toBeUndefined()
    expect(by(made.ids.back).ask).toBeUndefined()
    expect(by(made.ids.open).ask).toBeDefined()
    await shot('after')
  } finally {
    await app.close().catch(() => undefined)
    for (const d of [data, proj, fake, home]) rmSync(d, { recursive: true, force: true })
  }
})
