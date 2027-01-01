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
import { decide } from './decide'

/**
 * Conductor: a project's Main chat and its sessions. Turned on, chats connected to it with
 * their numbers, listed and read by the Main chat's own tools (called over HTTP the way Claude
 * Code calls them), closed and reopened from the Sessions tab, routing set to Auto.
 */
let mcpUrl = ''
let wsId = ''
let mainId = ''

/**
 * The agents list on screen. The desk keeps its other one (the compact column) mounted but hidden, so
 * a page-wide lookup finds everything in it twice.
 */
const shownPanel = (page: Page): Locator => page.locator('[data-testid=conductor-panel]:visible')

/** The Active / Closed filter: segments in a wide view, a menu in a narrow one. */
async function pickFilter(page: Page, which: 'active' | 'closed'): Promise<void> {
  const menu = shownPanel(page).getByTestId('conductor-filter-menu')
  if (await menu.isVisible()) await menu.selectOption(which)
  else await shownPanel(page).getByTestId(`conductor-filter-${which}`).click()
}

async function tool(
  name: string,
  args: Record<string, unknown> = {},
  chat = mainId
): Promise<string> {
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

test('conductor: Main chat, numbered sessions, the Sessions tab, its own tools', async () => {
  test.setTimeout(90_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-conductor-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-conductor-proj-'))
  writeFileSync(join(proj, 'README.md'), '# e2e\n')
  const urlFile = join(data, 'mcp-url.txt')
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_PROJECT: proj,
      COVE_E2E_MCP_URL_FILE: urlFile,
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
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 20_000 })
    await expect.poll(() => existsSync(urlFile)).toBe(true)
    mcpUrl = readFileSync(urlFile, 'utf8')

    const made = await page.evaluate(async () => {
      const tree = await window.cove.storeTree()
      const ws = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!
      const a = await window.cove.chatCreate(ws.id)
      const b = await window.cove.chatCreate(ws.id)
      const state = await window.cove.conductorEnable(ws.id, [a])
      return { wsId: ws.id, a, b, state }
    })
    wsId = made.wsId
    mainId = made.state!.chatId
    await tool('app_rename_chat', { chatId: made.a, title: 'Fix the header' }, made.a)
    await tool('app_rename_chat', { chatId: made.b, title: 'Pricing page' }, made.b)
    // Main exists, chat `a` is connected as #101.
    expect(made.state!.sessions.map((s) => s.ticket)).toEqual([101])
    expect(made.state!.unlinked.map((c) => c.chatId)).toContain(made.b)

    // The Main chat's own tools.
    const list = await tool('conductor_list_sessions')
    expect(list).toContain('#101')
    expect(list).toContain('Routing: Confirm')
    expect(await tool('conductor_adopt_session', { chatId: made.b })).toContain('#102')
    expect(
      await tool('conductor_note_session', { ticket: 102, summary: 'Waiting on the design' })
    ).toContain('Noted')
    expect(await tool('conductor_list_sessions')).toContain('Waiting on the design')
    // Main has a record of every session, the connected ones included, without saving any itself.
    const records = await tool('conductor_recall', { kind: 'history' })
    expect(records).toContain('Title: Pricing page')
    expect(await tool('conductor_inspect_session', { ticket: 101 })).toContain('#101')
    // Each session drives a browser of its own, as any chat does.
    writeFileSync(join(proj, 'a.html'), '<title>Session A</title><h1>Page of A</h1>')
    writeFileSync(join(proj, 'b.html'), '<title>Session B</title><h1>Page of B</h1>')
    await tool('browser_navigate', { url: `file://${join(proj, 'a.html')}` }, made.a)
    await tool('browser_navigate', { url: `file://${join(proj, 'b.html')}` }, made.b)
    await expect.poll(() => tool('browser_read_page', {}, made.a)).toContain('Page of A')
    await expect.poll(() => tool('browser_read_page', {}, made.b)).toContain('Page of B')
    expect(await tool('browser_read_page', {}, made.a)).not.toContain('Page of B')
    // Any other chat of the project has no Conductor tools.
    const other = await tool('conductor_list_sessions', {}, made.a).catch((e) => String(e))
    expect(other).not.toContain('#101')

    // A session asks to run something: the Sessions tab shows what, and Approve answers it.
    const asked = tool(
      'permission_prompt',
      { tool_name: 'Bash', input: { command: 'rm -rf build' } },
      made.a
    )
    asked.catch(() => undefined) // a failure below must not be hidden by this one
    await expect.poll(() => tool('conductor_list_sessions')).toContain('Needs you')
    // The way in: the Conductor section under Routines opens Main as the Conductor view.
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 20_000 })
    await page
      .getByTestId('sidebar-conductor-row')
      .first()
      .locator('.sidebar-conductor-name')
      .click()
    await expect(shownPanel(page).getByTestId('conductor-main-here')).toBeVisible({
      timeout: 10_000
    })
    // The window's sidebar is macOS vibrancy, which a page capture cannot see (it comes out black
    // or white): give captures a solid stand-in so they look like the app.
    if (process.env.SHOT)
      await page.addStyleTag({
        content:
          'html[data-theme="dark"] .sidebar{background:#26272e!important}html:not([data-theme="dark"]) .sidebar{background:#f1f1f4!important}'
      })
    // The list only says that one waits; Decide brings the card up above the Conductor's message box:
    // a plain line, the careful tag, the command itself.
    const panel = shownPanel(page)
    await expect(panel.getByTestId('conductor-decide')).toContainText('remove build')
    await panel.getByTestId('conductor-decide').click()
    const appr = page.getByTestId('conductor-escalations')
    await expect(appr.getByTestId('approval-line')).toHaveText(
      'wants to remove build and everything in it'
    )
    await expect(appr.getByTestId('approval-careful')).toContainText('deletes recursively')
    if (process.env.SHOT)
      for (const theme of ['dark', 'light']) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
        await page.screenshot({ path: join(process.env.SHOT, `approval-card-${theme}.png`) })
      }
    await decide(page, 'approve')
    expect(await asked).toContain('allow')
    await expect(page.locator('[data-testid=conductor-decide]:visible')).toHaveCount(0)
    // And one denied from the same place.
    const refused2 = tool(
      'permission_prompt',
      { tool_name: 'Bash', input: { command: 'git push' } },
      made.a
    )
    refused2.catch(() => undefined) // a failure below must not be hidden by this one
    await expect(appr.getByTestId('approval-line')).toContainText('wants to run: git push', {
      timeout: 10_000
    })
    await expect(appr.getByTestId('approval-careful')).toContainText('pushes')
    await decide(page, 'deny')
    expect(await refused2).toContain('deny')

    // The Sessions tab.
    // The way in: the Conductor section under Routines opens Main as the Conductor view.
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 20_000 })
    await page
      .getByTestId('sidebar-conductor-row')
      .first()
      .locator('.sidebar-conductor-name')
      .click()
    await expect(shownPanel(page).getByTestId('conductor-main-here')).toBeVisible({
      timeout: 10_000
    })
    // The window's sidebar is macOS vibrancy, which a page capture cannot see (it comes out black
    // or white): give captures a solid stand-in so they look like the app.
    if (process.env.SHOT)
      await page.addStyleTag({
        content:
          'html[data-theme="dark"] .sidebar{background:#26272e!important}html:not([data-theme="dark"]) .sidebar{background:#f1f1f4!important}'
      })
    await expect(panel).toHaveCount(1)
    await expect(panel.getByTestId('conductor-session')).toHaveCount(2)
    // A session shows its title, its tracker key when it has one, and the number the Conductor
    // says (#101), so what it mentions can be matched.
    await expect(panel).toContainText('#101')
    await expect(panel).toContainText('Fix the header')
    await expect(panel).toContainText('Pricing page')
    await expect(panel).toContainText('Waiting on the design')
    if (process.env.SHOT) {
      await page.evaluate(() => document.querySelector('.intro')?.remove())
      await page.waitForTimeout(300)
      await page.screenshot({ path: join(process.env.SHOT, 'conductor-panel.png') })
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
      await page.waitForTimeout(300)
      await page.screenshot({ path: join(process.env.SHOT, 'conductor-panel-dark.png') })
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
    }

    // The sessions live under the Conductor, not in the project's own list.
    await expect(page.getByTestId('sidebar-conductor')).toBeVisible()
    // The chat's header says Conductor, the top bar only the project, and there is no quick-ask row.
    await expect(page.getByTestId('conductor-mainhead')).toContainText('Conductor')
    await expect(page.getByTestId('conductor-chips')).toHaveCount(0)
    await expect(page.locator('.workspace-chat')).toHaveCount(0)
    // Under Routines, the Conductors you have started: pick one to open Main with its Sessions.
    const crow = page.getByTestId('sidebar-conductor-row')
    await expect(crow).toHaveCount(1)
    await expect(crow).toContainText('e2e-project')
    // Recents lists every recent session, a Conductor's agents too; nothing else in the sidebar does.
    await expect(page.getByTestId('sidebar-recents')).toContainText('Pricing page')
    const besidesRecents = await page.locator('.sidebar').evaluate((el) => {
      const copy = el.cloneNode(true) as HTMLElement
      copy.querySelector('[data-testid="sidebar-recents"]')!.remove()
      return copy.textContent ?? ''
    })
    expect(besidesRecents).toContain('e2e-project')
    expect(besidesRecents).not.toContain('Pricing page')

    // Peek shows a session's latest messages under its card.
    await panel.getByTestId('conductor-session').first().hover()
    await panel.getByRole('button', { name: 'Peek' }).first().click()
    await expect(panel.locator('.cd-peek')).toContainText(
      /Nothing in that conversation yet|USER|AGENT/
    )
    await panel.getByRole('button', { name: 'Peek' }).first().click()
    await expect(panel.locator('.cd-peek')).toHaveCount(0)

    // In Main, a session's question is a card above the composer.
    await expect(panel.getByTestId('conductor-main-here')).toBeVisible()
    const asked3 = tool(
      'permission_prompt',
      { tool_name: 'Bash', input: { command: 'make deploy' } },
      made.a
    )
    asked3.catch(() => undefined) // a failure below must not be hidden by this one
    await expect(page.getByTestId('conductor-escalations')).toContainText(
      'wants to run: make deploy',
      {
        timeout: 10_000
      }
    )
    if (process.env.SHOT) {
      await page.screenshot({ path: join(process.env.SHOT, 'conductor-1-needs-you.png') })
      for (const theme of ['dark', 'light']) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
        await page.screenshot({ path: join(process.env.SHOT, `approval-banner-${theme}.png`) })
      }
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
    }

    await expect(page.getByTestId('conductor-escalations')).toContainText('Fix the header')
    await expect(
      page.getByTestId('conductor-escalations').getByTestId('approval-careful')
    ).toContainText('publishes')
    // The command folds behind Show command, which opens it inside the card.
    await page.waitForTimeout(800) // a card that just came takes no press
    await page.getByTestId('conductor-escalations').getByTestId('approval-show-command').click()
    await expect(
      page.getByTestId('conductor-escalations').locator('.dec-cmd')
    ).toContainText('make deploy')
    // Inspect opens that session in the column beside Main.
    await page.getByTestId('conductor-escalations').getByRole('button', { name: 'Open', exact: true }).click()
    await expect(page.getByTestId('conductor-inspector')).toBeVisible()
    if (process.env.SHOT)
      await page.screenshot({ path: join(process.env.SHOT, 'conductor-2-inspector.png') })

    await page
      .getByTestId('conductor-inspector')

      .getByTestId('conductor-inspector-back')
      .click()
    await decide(page, 'approve')
    expect(await asked3).toContain('allow')
    await expect(page.getByTestId('conductor-escalations')).toHaveCount(0)
    // The side panel is per conversation: bring Sessions back on Main for what follows.
    await page.waitForTimeout(1500) // let the pane settle after the card goes

    // Routing, from the panel and as the Main chat sees it.
    // In Main, routing is in the settings under the message box (folded behind the agent's logo in
    // a narrow column).
    const settings = page.getByTestId('chat-settings-button').filter({ visible: true })
    if (!(await settings.count())) await page.locator('.easy-input-agent:visible').first().click()
    await settings.click()
    const routing = page.getByTestId('setting-routing').filter({ visible: true })
    await routing.getByRole('button', { name: 'Auto', exact: true }).click()
    await expect(routing).toHaveAttribute('data-value', 'auto')
    await page.keyboard.press('Escape')
    await expect(settings).toHaveAttribute('aria-label', /Auto routing/)
    await expect.poll(() => tool('conductor_list_sessions')).toContain('Routing: Auto')

    // Closed from the panel, reopened. (The chat on screen stays in the list, so look at Main.)
    await expect(panel.getByTestId('conductor-main-here')).toBeVisible()
    // The side panel is per conversation: open Sessions again on Main if it is not there.
    await panel.getByTestId('conductor-session').first().hover()
    await panel.getByRole('button', { name: 'Close', exact: true }).first().click()
    await expect(panel.getByTestId('conductor-session')).toHaveCount(1)
    await pickFilter(page, 'closed')
    await panel.getByTestId('conductor-session').first().hover()
    await panel.getByRole('button', { name: 'Reopen' }).click()
    await pickFilter(page, 'active')
    await expect(panel.getByTestId('conductor-session')).toHaveCount(2)

    // Main spawns another: its row appears (fresh) and settles after a moment.
    await tool('conductor_spawn_session', { task: 'Look at the footer.', title: 'Footer pass' })
    await expect(panel.getByTestId('conductor-session')).toHaveCount(3, { timeout: 20_000 })
    await expect(panel.locator('.cr.fresh')).toHaveCount(1)
    if (process.env.SHOT)
      await page.screenshot({ path: join(process.env.SHOT, 'conductor-3-spawning.png') })

    await expect(panel.locator('.cr.fresh')).toHaveCount(0, { timeout: 8000 })
  } finally {
    await app.close()
    for (const d of [data, proj]) rmSync(d, { recursive: true, force: true })
  }
})

/** A stand-in `claude`: writes down each message it is given, and answers with one sentence. */
const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) { console.log('Header'); process.exit(0) }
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
    if (text.includes('ROUTE-IT')) {
      // As the real tools answer: a refused spawn (no session, so no "Started"), then two sends
      // whose results name the agent they reached ([agent:<id>]; the receipt finds it by number).
      const t = Date.now()
      out({ type: 'assistant', message: { id: 'r' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: 'ts' + t, name: 'mcp__cove-browser__conductor_spawn_session', input: { title: 'Refused brief', task: 'Do the refused thing.' } }] } })
      out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'ts' + t, is_error: true, content: [{ type: 'text', text: 'Not delegated: the person has not asked for that yet.' }] }] } })
      out({ type: 'assistant', message: { id: 'r' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: 'tu' + t, name: 'mcp__cove-browser__conductor_send_to_session', input: { ticket: 101, text: 'Please also check the footer spacing.' } }, { type: 'tool_use', id: 'tv' + t, name: 'mcp__cove-browser__conductor_send_to_session', input: { ticket: 102, text: 'Second note for the pricing page.' } }] } })
      out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu' + t, content: [{ type: 'text', text: 'Sent to #101. [agent:e2e-101]' }] }, { type: 'tool_result', tool_use_id: 'tv' + t, content: [{ type: 'text', text: 'Sent to #102. [agent:e2e-102]' }] }] } })
    }
    out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'I fixed the header so it never wraps. Everything else is as it was.' }] } })
    out({ type: 'result', subtype: 'success', is_error: false, result: 'done' })
  }
})
`

test('conductor: Main starts a worker, which gets its brief and leaves a summary', async () => {
  test.setTimeout(120_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-conductor2-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-conductor2-proj-'))
  const fake = mkdtempSync(join(tmpdir(), 'cove-conductor2-cli-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-conductor2-home-'))
  const log = join(fake, 'messages.log')
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  writeFileSync(join(proj, 'README.md'), '# e2e\n')
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const urlFile = join(data, 'mcp-url.txt')
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_PROJECT: proj,
      COVE_E2E_MCP_URL_FILE: urlFile,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      FAKE_LOG: log,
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
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 20_000 })
    await expect.poll(() => existsSync(urlFile)).toBe(true)
    mcpUrl = readFileSync(urlFile, 'utf8')
    const made = await page.evaluate(async () => {
      const tree = await window.cove.storeTree()
      const ws = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!
      return { wsId: ws.id, state: await window.cove.conductorEnable(ws.id, []) }
    })
    wsId = made.wsId
    mainId = made.state!.chatId

    const started = await tool('conductor_spawn_session', {
      task: 'Fix the header so it never wraps on a phone.',
      title: 'Fix the header'
    })
    expect(started).toContain('#101')
    // The worker got the brief, as typed.
    await expect
      .poll(() => (existsSync(log) ? readFileSync(log, 'utf8') : ''))
      .toContain('Fix the header so it never wraps on a phone.')
    // It finished a turn: the list carries its summary, written by Superagent.
    await expect
      .poll(() => tool('conductor_list_sessions'), { timeout: 20_000 })
      .toContain('I fixed the header so it never wraps.')
    // A follow-up goes to the same worker.
    expect(
      await tool('conductor_send_to_session', { ticket: 101, text: 'Also check the footer.' })
    ).toContain('#101')
    await expect.poll(() => readFileSync(log, 'utf8')).toContain('Also check the footer.')
    // A second task is a second session.
    expect(await tool('conductor_spawn_session', { task: 'Look at the pricing page.' })).toContain(
      '#102'
    )

    // Main's memory: saved, recalled, updated by key, forgotten.
    expect(
      await tool('conductor_remember', {
        key: 'campaign table',
        kind: 'structure',
        text: 't800_campaigns: id, status, deleted'
      })
    ).toContain('Remembered')
    expect(await tool('conductor_recall', { query: 'deleted' })).toContain('t800_campaigns')
    // Every message to Main carries the Conductor state, with the memory index in it.
    await page
      .getByTestId('sidebar-conductor-row')
      .first()
      .locator('.sidebar-conductor-name')
      .click()
    await expect(shownPanel(page).getByTestId('conductor-main-here')).toBeVisible({
      timeout: 10_000
    })
    // The window's sidebar is macOS vibrancy, which a page capture cannot see (it comes out black
    // or white): give captures a solid stand-in so they look like the app.
    if (process.env.SHOT)
      await page.addStyleTag({
        content:
          'html[data-theme="dark"] .sidebar{background:#26272e!important}html:not([data-theme="dark"]) .sidebar{background:#f1f1f4!important}'
      })
    const input = page.locator('textarea.easy-input:visible').first()
    await input.fill('What is in the campaign table?')
    await input.press('Enter')
    await expect
      .poll(() => readFileSync(log, 'utf8'), { timeout: 20_000 })
      .toContain('[Conductor state, as of this message]')
    const said = readFileSync(log, 'utf8')
    expect(said).toContain('[structure] campaign table')
    // Recalled for it, not left to the model: the matching entry in full.
    expect(said).toContain('Your saved memory (conductor_recall reads an entry in full')
    expect(said).toContain('t800_campaigns: id, status, deleted')
    // Superagent keeps its own record of each session, whatever the model saves.
    expect(await tool('conductor_recall', { query: 'header' })).toContain(
      'Task: Fix the header so it never wraps on a phone.'
    )
    expect(said).toContain('What is in the campaign table?')
    // Its routing receipts show in Main as cards, not raw tool steps (the stand-in calls none, so
    // this only checks the transcript does not show the state block to the person).
    await expect(page.locator('.easy-chat:visible')).not.toContainText('[Conductor state')
    // A routing receipt in Main, and Move ▾ sends it to another session instead.
    await input.fill('ROUTE-IT please')
    await input.press('Enter')
    const receipt = page.locator('.easy-receipt.sent:visible').first()
    await expect(receipt).toBeVisible({ timeout: 20_000 })
    // The refused spawn created nothing: a quiet "Not started" line, never a "Started" receipt.
    const refused = page.getByTestId('receipt-failed').filter({ hasText: 'Refused brief' })
    await expect(refused).toContainText('Not started')
    await expect(page.locator('.easy-receipt.new:visible')).toHaveCount(0)
    // The receipt names its target (title, number chip), and two in a row each name their own.
    await expect(receipt).toContainText('Sent to')
    await expect(receipt.getByTestId('receipt-agent')).toContainText('Fix the header')
    await expect(receipt.getByTestId('receipt-agent')).toContainText('#101')
    await expect(receipt.getByTestId('receipt-preview')).toContainText('footer spacing')
    const second = page.locator('.easy-receipt.sent:visible').nth(1)
    await expect(second.getByTestId('receipt-agent')).toContainText(/pricing/i)
    await expect(second.getByTestId('receipt-agent')).toContainText('#102')
    // Clicking the name opens that agent beside Main and pulses its row.
    await second.getByTestId('receipt-agent').click()
    await expect(page.getByTestId('conductor-inspector')).toBeVisible({ timeout: 10_000 })
    await page.locator('.cd-insp-back').click()
    await expect(
      shownPanel(page)
        .getByTestId('conductor-session')
        .filter({ hasText: /pricing/i })
        .first()
    ).toBeVisible()
    if (process.env.SHOT)
      await page.screenshot({ path: join(process.env.SHOT, 'conductor-4-receipt.png') })
    if (process.env.SHOT) {
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
      await page.screenshot({ path: join(process.env.SHOT, 'conductor-4-receipt-dark.png') })
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
    }

    await receipt.getByTestId('receipt-move').click()
    if (process.env.SHOT)
      await page.screenshot({ path: join(process.env.SHOT, 'conductor-5-move-menu.png') })

    await page
      .getByTestId('receipt-move-menu')
      .locator('button')
      .filter({ hasText: /pricing/i })
      .first()
      .click()
    await expect(receipt).toContainText('Moved from')
    await expect
      .poll(() => readFileSync(log, 'utf8'), { timeout: 20_000 })
      .toContain('Please also check the footer spacing.')
    await expect
      .poll(() => readFileSync(log, 'utf8'), { timeout: 20_000 })
      .toContain('Leave my last request')
    // The inspector: a card opens the session's conversation inside the view, and a message
    // goes to it directly.
    const panel2 = shownPanel(page)
    await panel2
      .getByTestId('conductor-session')
      .filter({ hasText: 'Fix the header' })
      .locator('.cr-open')
      .click()
    const insp = page.getByTestId('conductor-inspector')
    // Below the header: the agent's own chat (its real EasyChat), docked in the pane.
    const docked = page.getByTestId('agent-docked-chat')
    await expect(docked).toContainText('Fix the header so it never wraps on a phone.', {
      timeout: 10_000
    })
    await docked.locator('textarea.easy-input').fill('And the logo size, please.')
    await docked.locator('textarea.easy-input').press('Enter')
    await expect
      .poll(() => readFileSync(log, 'utf8'), { timeout: 20_000 })
      .toContain('And the logo size, please.')
    // One quiet way out to the agent's own full chat; the old button row is gone.
    for (const gone of ['Live beside the Conductor', 'Detach', 'Close', 'Open chat'])
      await expect(insp.getByRole('button', { name: gone, exact: true })).toHaveCount(0)
    const full = insp.getByTestId('conductor-inspector-full')
    await expect(full).toHaveAttribute('aria-label', 'Open big')
    await full.click()
    // A modal over the Conductor; its Full screen button leaves for the agent's own full chat.
    await expect(page.getByTestId('dock-big-head')).toBeVisible({ timeout: 10_000 })
    await page.getByTestId('dock-big-full').click()
    await expect(page.getByTestId('conductor-inspector')).toHaveCount(0, { timeout: 10_000 })
    await expect(page.locator('textarea.easy-input:visible')).toHaveCount(1, { timeout: 10_000 })
    expect(await tool('conductor_forget', { key: 'campaign table' })).toContain('Forgot')
    expect(await tool('conductor_recall', { query: 'deleted' })).toContain('Nothing saved')
  } finally {
    await app.close()
    for (const d of [data, proj, fake, home]) rmSync(d, { recursive: true, force: true })
  }
})

test('conductor: each session gets its own worktree, and closing one with unmerged commits asks first', async () => {
  test.setTimeout(120_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-conductor3-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-conductor3-proj-'))
  const fake = mkdtempSync(join(tmpdir(), 'cove-conductor3-cli-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-conductor3-home-'))
  const log = join(fake, 'messages.log')
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  // A real git repository with one commit on main.
  const git = (cwd: string, ...a: string[]): string =>
    execFileSync('git', ['-C', cwd, ...a], {
      encoding: 'utf8',
      env: { ...process.env, HOME: home }
    })
  git(proj, 'init', '-q', '-b', 'main')
  git(proj, 'config', 'user.email', 'e2e@example.com')
  git(proj, 'config', 'user.name', 'e2e')
  writeFileSync(join(proj, 'README.md'), '# e2e\n')
  git(proj, 'add', '.')
  git(proj, 'commit', '-qm', 'first')
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const urlFile = join(data, 'mcp-url.txt')
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_PROJECT: proj,
      COVE_E2E_MCP_URL_FILE: urlFile,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      FAKE_LOG: log,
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
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 20_000 })
    await expect.poll(() => existsSync(urlFile)).toBe(true)
    mcpUrl = readFileSync(urlFile, 'utf8')
    const made = await page.evaluate(async () => {
      const tree = await window.cove.storeTree()
      const ws = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!
      return { wsId: ws.id, state: await window.cove.conductorEnable(ws.id, []) }
    })
    wsId = made.wsId
    mainId = made.state!.chatId

    // Two tasks, two sessions, each in a worktree of its own on its own branch.
    await tool('conductor_spawn_session', {
      task: 'Fix the header so it never wraps.',
      title: 'Fix the header'
    })
    await tool('conductor_spawn_session', { task: 'Redo the pricing page.', title: 'Pricing page' })
    const cwds = async (): Promise<(string | null)[]> =>
      page.evaluate(async (ws) => {
        const chats = await window.cove.chatList(ws)
        return chats.filter((c) => c.ticketNumber != null).map((c) => c.cwd)
      }, wsId)
    await expect
      .poll(async () => (await cwds()).filter(Boolean).length, { timeout: 20_000 })
      .toBe(2)
    const [a, b] = (await cwds()) as string[]
    expect(a).not.toBe(b)
    expect(a).not.toBe(proj)
    const branchA = git(a, 'rev-parse', '--abbrev-ref', 'HEAD').trim()
    const branchB = git(b, 'rev-parse', '--abbrev-ref', 'HEAD').trim()
    expect(branchA).not.toBe('main')
    expect(branchA).not.toBe(branchB)
    // The list says which branch each session is on.
    await expect.poll(() => tool('conductor_list_sessions')).toContain(branchA)

    // #101 commits on its branch: closing it asks how, until told.
    writeFileSync(join(a, 'header.txt'), 'fixed\n')
    git(a, 'add', '.')
    git(a, 'commit', '-qm', 'Fix the header')
    expect(await tool('conductor_list_sessions')).toContain('1 unmerged')
    // #102 edits the same file without committing: Main's list shows the collision.
    writeFileSync(join(b, 'header.txt'), 'other\n')
    const listed = await tool('conductor_list_sessions')
    expect(listed).toContain('touches header.txt')
    expect(listed).toContain('Overlap: #101 and #102 both change header.txt')
    rmSync(join(b, 'header.txt'))
    const refused = await tool('conductor_close_session', { ticket: 101 }).catch((e) => String(e))
    expect(refused).toContain('not in the main branch')
    expect(await tool('conductor_list_sessions')).toContain('#101')
    // Merged and kept open: the commit lands on main, and the session stays in the list. A merge is
    // refused while the agent is still on its first turn: ask again until it is done, then judge the
    // first real answer.
    const mergeWhenDone = async (ticket: number): Promise<string> => {
      let answer = ''
      await expect
        .poll(
          async () => {
            answer = await tool('conductor_merge_session', { ticket }).catch((e) => String(e))
            return answer
          },
          { timeout: 20_000 }
        )
        .not.toContain('is still working')
      return answer
    }
    // Main cannot merge on its own say: the person says so in the Conductor.
    expect(await mergeWhenDone(101)).toContain("needs the person's own go")
    expect(git(proj, 'log', '--oneline', 'main')).not.toContain('Fix the header')
    await page.getByTestId('sidebar-conductor-row').first().locator('.sidebar-conductor-name').click()
    const say = page.locator('textarea.easy-input:visible').first()
    await say.fill('Merge #101 and #102 into main.')
    await say.press('Enter')
    await expect.poll(() => readFileSync(log, 'utf8'), { timeout: 20_000 }).toContain('Merge #101 and #102')
    expect(await mergeWhenDone(101)).toContain('stays open')
    expect(git(proj, 'log', '--oneline', 'main')).toContain('Fix the header')
    expect(await tool('conductor_list_sessions')).toContain('#101')
    expect(await tool('conductor_list_sessions')).not.toContain('1 unmerged')
    // Closed: nothing is left to ask about.
    expect(await tool('conductor_close_session', { ticket: 101 })).toContain('Closed #101')
    expect(await tool('conductor_list_sessions')).not.toContain('#101')
    // #102 changes the same file differently: merging it conflicts. Nothing lands on main, the
    // session stays, and Main is told why.
    writeFileSync(join(b, 'header.txt'), 'other\n')
    git(b, 'add', '.')
    git(b, 'commit', '-qm', 'Another header')
    const mainBefore = git(proj, 'rev-parse', 'main').trim()
    const conflict = await mergeWhenDone(102)
    expect(conflict).toContain('Could not merge')
    expect(git(proj, 'rev-parse', 'main').trim()).toBe(mainBefore)
    expect(readFileSync(join(proj, 'header.txt'), 'utf8')).toBe('fixed\n')
    expect(await tool('conductor_list_sessions')).toContain('#102')
    // It holds work that is not on main, so Main cannot close it on its own say, not even by claiming
    // the person said yes: it gets the question to ask, and #102 stays.
    for (const claim of [{}, { unsaved_ok: true }]) {
      const held = await tool('conductor_close_session', { ticket: 102, how: 'keep', ...claim })
      expect(held).toContain('Not closed')
      expect(held).toContain('unmerged work')
      expect(held).toContain('Close anyway')
    }
    expect(await tool('conductor_list_sessions')).toContain('#102')
    // The person says it in Main. Closed keeping its branch: the work is still there to sort out by hand.
    await page
      .getByTestId('sidebar-conductor-row')
      .first()
      .locator('.sidebar-conductor-name')
      .click()
    const input = page.locator('textarea.easy-input:visible').first()
    await input.fill('Yes, close #102 anyway.')
    await input.press('Enter')
    await expect
      .poll(() => readFileSync(log, 'utf8'), { timeout: 20_000 })
      .toContain('Yes, close #102 anyway.')
    expect(
      await tool('conductor_close_session', { ticket: 102, how: 'keep', unsaved_ok: true })
    ).toContain('Closed #102')
    expect(await tool('conductor_list_sessions')).not.toContain('#102')
    expect(git(proj, 'branch', '--list')).toContain(branchB)
    // Closed, but still known: its record keeps the task and says how it ended.
    const kept = await tool('conductor_recall', { query: 'Pricing' })
    expect(kept).toContain('Title: Pricing page')
    expect(kept).toContain('Status: closed')
  } finally {
    await app.close()
    for (const d of [data, proj, fake, home]) rmSync(d, { recursive: true, force: true })
  }
})
