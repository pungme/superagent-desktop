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

let mcpUrl = ''
let wsId = ''
async function tool(name: string, args: Record<string, unknown>, chat: string): Promise<string> {
  const res = await fetch(
    `${mcpUrl}?ws=${encodeURIComponent(wsId)}&chat=${encodeURIComponent(chat)}`,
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
        params: { name, arguments: args }
      })
    }
  )
  const text = await res.text()
  const json = text.startsWith('{')
    ? text
    : text
        .split('\n')
        .find((l) => l.startsWith('data: '))!
        .slice(6)
  const msg = JSON.parse(json) as {
    result?: { content: { text?: string }[] }
    error?: { message: string }
  }
  if (msg.error) throw new Error(msg.error.message)
  return msg.result!.content.map((c) => c.text ?? '').join('\n')
}

test('Needs you is only a request with choices, and the card answers it', async () => {
  test.setTimeout(180_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-answer-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-answer-proj-'))
  const fake = mkdtempSync(join(tmpdir(), 'cove-answer-cli-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-answer-home-'))
  const log = join(fake, 'messages.log')
  const urlFile = join(data, 'mcp-url.txt')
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
        COVE_E2E_MCP_URL_FILE: urlFile,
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
        ['ask', 'Capture pass'],
        ['text', 'Score badge'],
        ['perm', 'Release check'],
        ['done', 'Scroll fix']
      ]) {
        ids[k] = await window.cove.chatCreate(w.id)
        await window.cove.chatUpdate(ids[k], { title })
      }
      const st = await window.cove.conductorEnable(w.id, Object.values(ids))
      return { ids, ws: w.id, main: st!.chatId }
    })
    wsId = made.ws
    await page.waitForTimeout(500)
    await app.close()
    sql(
      join(data, 'cove.db'),
      [
        'BEGIN;',
        ev(made.ids.ask, 1, 'user', { text: 'Build the flow' }),
        ev(made.ids.ask, 2, 'assistant', { text: REPLIES.ask }),
        ev(made.ids.text, 1, 'user', { text: 'Pick thresholds' }),
        ev(made.ids.text, 2, 'assistant', { text: REPLIES.text }),
        ev(made.ids.perm, 1, 'user', { text: 'Check the release' }),
        ev(made.ids.perm, 2, 'assistant', { text: 'Looking at the release now.' }),
        ev(made.ids.done, 1, 'user', { text: 'Fix the scroll' }),
        ev(made.ids.done, 2, 'assistant', { text: REPLIES.done }),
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
    await expect.poll(() => existsSync(urlFile)).toBe(true)
    mcpUrl = readFileSync(urlFile, 'utf8')
    if (process.env.SHOT)
      await page.addStyleTag({
        content:
          'html[data-theme="dark"] .sidebar{background:#26272e!important}html:not([data-theme="dark"]) .sidebar{background:#f1f1f4!important}'
      })
    const shot = async (name: string): Promise<void> => {
      if (!process.env.SHOT) return
      mkdirSync(process.env.SHOT, { recursive: true })
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
        await page.waitForTimeout(300)
        await page.screenshot({ path: join(process.env.SHOT, `answer-${name}-${theme}.png`) })
      }
    }

    // A real permission prompt from the "Release check" agent.
    const asked = tool(
      'permission_prompt',
      { tool_name: 'Bash', input: { command: 'git push origin main' } },
      made.ids.perm
    )
    asked.catch(() => undefined) // a failure below must not be hidden by this one
    await page.getByTestId('sidebar-conductor-row').first().locator('.sidebar-conductor-name').click()
    const card = (id: string): Locator =>
      page.locator(`[data-testid=conductor-session][data-chat="${id}"]`).filter({ visible: true })
    await expect(card(made.ids.ask)).toBeVisible({ timeout: 15_000 })

    // 1. Only requests with choices are Needs you.
    await expect(card(made.ids.ask)).toHaveAttribute('data-state', 'needs-you')
    await expect(card(made.ids.perm)).toHaveAttribute('data-state', 'needs-you', {
      timeout: 10_000
    })
    await expect(card(made.ids.text)).not.toHaveAttribute('data-state', 'needs-you')
    await expect(card(made.ids.done)).not.toHaveAttribute('data-state', 'needs-you')
    // 2. The request is on the card: question, options, what happens next.
    // The card in the list only points to it: the request stands above the Conductor's message box.
    const box = page.getByTestId('conductor-escalations')
    const ask = page.getByTestId('conductor-card-ask')
    await expect(card(made.ids.ask).getByTestId('conductor-decide')).toContainText('Run the capture pass')
    await expect(card(made.ids.ask).getByRole('button', { name: /Yes, run it/ })).toHaveCount(0)
    await card(made.ids.ask).getByTestId('conductor-decide').click()
    await expect(ask).toContainText('Run the capture pass on all 17 screens?')
    await expect(ask.getByRole('button', { name: /Yes, run it/ })).toBeVisible()
    await expect(ask.getByTestId('conductor-ask-next')).toContainText('runs the capture pass')
    await expect(card(made.ids.perm).getByTestId('conductor-decide')).toContainText('git push origin main')
    // A plain-text question shows no buttons and no amber, and no ask on the card.
    await expect(card(made.ids.text).getByTestId('conductor-card-ask')).toHaveCount(0)
    await expect(card(made.ids.text).getByTestId('conductor-pill')).not.toContainText('Needs you')
    await shot('before-answering')

    // The phone gets the same request, not a flag: `conductor.get` carries the ask block's
    // question, options and next line, and the permission's details; a plain question carries none.
    const sessions = await page.evaluate(
      async (ws) => (await window.cove.conductorGet(ws))!.sessions,
      wsId
    )
    const wire = (id: string): (typeof sessions)[number] => sessions.find((x) => x.chatId === id)!
    expect(wire(made.ids.ask).ask).toMatchObject({
      question: 'Run the capture pass on all 17 screens?',
      next: 'After you choose, it runs the capture pass and posts the screenshots here.',
      options: [
        { label: 'Yes, run it', hint: 'About 4 minutes' },
        { label: 'Only the 5 changed screens' }
      ]
    })
    expect(wire(made.ids.perm).approval).toMatchObject({
      preview: expect.stringContaining('git push origin main'),
      line: expect.stringMatching(/push/i)
    })
    expect(wire(made.ids.perm).approval!.requestId).toBeTruthy()
    expect(wire(made.ids.text).ask).toBeUndefined()
    expect(wire(made.ids.text).approval).toBeUndefined()
    expect(wire(made.ids.text).state).not.toBe('needs-you')
    expect(wire(made.ids.done).state).not.toBe('needs-you')

    // 3. Other…: a custom answer from the list reaches the agent, and the card leaves Needs you.
    await page.waitForTimeout(800) // a card that just came takes no answer
    await ask.getByTestId('choices-other').click()
    await ask.getByTestId('choices-other-input').fill('Only the login screens, please')
    await ask.getByRole('button', { name: 'Send' }).click()
    // Over: the question may still stand there, with nothing left to press.
    await expect(box.getByRole('button', { name: /Yes, run it/ })).toHaveCount(0)
    await expect(card(made.ids.ask)).not.toHaveAttribute('data-state', 'needs-you', {
      timeout: 2000
    })
    await expect(card(made.ids.ask).getByTestId('conductor-sent')).toContainText(
      'Sent: Only the login screens, please'
    )
    await expect
      .poll(() => (existsSync(log) ? readFileSync(log, 'utf8') : ''))
      .toContain('Only the login screens, please')
    await shot('after-answering')

    // 4. Allow on the permission card.
    await expect(box.getByTestId('approval-strip-approve')).toBeVisible({ timeout: 5000 })
    await page.waitForTimeout(800)
    await box.getByTestId('approval-strip-approve').click()
    expect(await asked).toContain('allow')
    await expect(card(made.ids.perm)).not.toHaveAttribute('data-state', 'needs-you', {
      timeout: 3000
    })
  } finally {
    await app.close().catch(() => undefined)
    for (const d of [data, proj, fake, home]) rmSync(d, { recursive: true, force: true })
  }
})
