import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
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
import { join } from 'node:path'

/**
 * Conductor rules (shared/conductor-rules.ts): added, edited, paused, deleted and undone in
 * Settings → Conductor; then the person tells Main in chat to drop one and add another, and a
 * stand-in model calls the real conductor_rules_* tools over Superagent's MCP server, as Claude
 * Code does. Settings follows live; Main's system prompt had the rules at its start, and its next
 * message carries the change in the state block.
 *
 * Real data (opt-in): COVE_PERF_DATA=<a folder with copies of cove.db and transcripts.sqlite>,
 * RULES_SHOTS=<folder> for the pictures, RULES_PROJECT (default wepush) whose Main gets the chat.
 */
const DATA = process.env.COVE_PERF_DATA
const SHOTS = process.env.RULES_SHOTS
const PROJECT = process.env.RULES_PROJECT ?? 'wepush'

/** A stand-in for Claude Code that uses the rules tools when asked to drop a rule. */
const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) { console.log('Header'); process.exit(0) }
const log = (s) => process.env.FAKE_LOG && fs.appendFileSync(process.env.FAKE_LOG, s + '\\n---\\n')
const pf = args.indexOf('--append-system-prompt-file')
const ps = args.indexOf('--append-system-prompt')
const system = pf >= 0 ? fs.readFileSync(args[pf + 1], 'utf8') : ps >= 0 ? args[ps + 1] : ''
log('[SYSTEM] ' + system)
let url = ''
try { const c = JSON.parse(fs.readFileSync(args[args.indexOf('--mcp-config') + 1], 'utf8')); url = Object.values(c.mcpServers)[0].url } catch {}
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-rules', model: 'claude-opus-5-5', tools: [] })
async function call(name, a) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: a } }) })
  const t = await res.text()
  const j = JSON.parse(t.startsWith('{') ? t : t.split('\\n').find((l) => l.startsWith('data: ')).slice(6))
  return j.result.content.map((c) => c.text).join('\\n')
}
let n = 0
async function use(name, input) {
  const id = 'tu' + (++n) + Date.now()
  out({ type: 'assistant', message: { id: 'm' + id, role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id, name: 'mcp__cove-browser__' + name, input }] } })
  const text = await call(name, input)
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }] }] } })
  return text
}
const say = (text) => out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text }] } })
let chain = Promise.resolve()
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
    let msg; try { msg = JSON.parse(line) } catch { continue }
    if (msg.type !== 'user') continue
    const text = typeof msg.message.content === 'string' ? msg.message.content : msg.message.content.map((p) => p.text || '').join('')
    log(text)
    chain = chain.then(async () => {
      if (/drop the rule about merging/i.test(text)) {
        const list = await use('conductor_rules_list', {})
        const m = list.match(/- (r[a-z0-9]{5})(?: \\(off\\))?: [^\\n]*merg/i)
        if (m) await use('conductor_rules_remove', { id: m[1] })
        await use('conductor_rules_add', { scope: 'global', text: 'Show me screenshots before landing UI changes' })
        say('Done: the merging rule is gone, and from now on I show you screenshots before any UI change lands. Asking before merges and releases still applies, as always.')
      } else {
        say('Noted.')
      }
      out({ type: 'result', subtype: 'success', is_error: false, result: 'done' })
    })
  }
})
`

let mcpUrl = ''
async function tool(
  name: string,
  args: Record<string, unknown>,
  ws: string,
  chat: string
): Promise<string> {
  const res = await fetch(
    `${mcpUrl}?ws=${encodeURIComponent(ws)}&chat=${encodeURIComponent(chat)}`,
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

let appRef: ElectronApplication | null = null
/** Light or dark as the app itself would be (the system's appearance too, not only the attribute). */
async function theme(page: Page, dark: boolean): Promise<void> {
  await appRef?.evaluate(({ nativeTheme }, d) => {
    nativeTheme.themeSource = d ? 'dark' : 'light'
  }, dark)
  await page.evaluate(
    (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
    dark
  )
  await page.waitForTimeout(300)
}

async function openRules(page: Page): Promise<void> {
  await page.click('.sidebar-settings[title="Settings"]')
  await page.click('.settings-nav-item:has-text("Conductor")')
  await expect(page.getByTestId('conductor-rules')).toBeVisible()
}

test('conductor rules: set in Settings, changed by the Conductor in chat', async () => {
  test.skip(!!DATA, 'the real-data run is the other test')
  test.setTimeout(150_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-rules-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-rules-proj-'))
  const fake = mkdtempSync(join(tmpdir(), 'cove-rules-cli-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-rules-home-'))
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
  appRef = app
  try {
    const page = await app.firstWindow()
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
    const mainId = made.state!.chatId

    // Settings → Conductor: empty, with the safety note and examples to tap.
    await openRules(page)
    await expect(page.getByTestId('conductor-rules-safety')).toContainText('merges to main')
    const examples = page.getByTestId('conductor-rules-examples')
    await expect(examples).toBeVisible()
    await examples.getByRole('button', { name: 'Always ask before merging' }).click()
    const rows = page.getByTestId('conductor-rule')
    await expect(rows).toHaveCount(1)
    await expect(examples).toHaveCount(0)
    // A project rule, typed.
    const projectList = page.locator('.crules-group[data-scope]:not([data-scope="global"])')
    await projectList.getByTestId('conductor-rules-add').fill('Answer status in 3 lines max')
    await projectList.getByTestId('conductor-rules-add').press('Enter')
    await expect(rows).toHaveCount(2)
    // Edit in place.
    await projectList.getByTestId('conductor-rule-text').click()
    await projectList.getByTestId('conductor-rule-edit-btn').click()
    await projectList.getByTestId('conductor-rule-edit').fill('Answer status in 4 lines max')
    await projectList.getByTestId('conductor-rule-edit').press('Enter')
    await expect(projectList.getByTestId('conductor-rule-text')).toHaveText(
      'Answer status in 4 lines max'
    )
    // Pause and resume.
    await projectList.locator('.crules-switch .switch-slider').click()
    await expect(projectList.locator('.crules-row.off')).toHaveCount(1)
    await projectList.locator('.crules-switch .switch-slider').click()
    await expect(projectList.locator('.crules-row.off')).toHaveCount(0)
    // Delete, then Undo.
    await projectList.getByTestId('conductor-rule-more').click()
    await page.getByRole('menuitem', { name: 'Delete' }).click()
    await expect(rows).toHaveCount(1)
    await page.getByTestId('conductor-rules-undo').getByRole('button', { name: 'Undo' }).click()
    await expect(rows).toHaveCount(2)
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true })
      for (const d of [false, true]) {
        await theme(page, d)
        await page.screenshot({ path: join(SHOTS, `fixture-settings-${d ? 'dark' : 'light'}.png`) })
      }
      await theme(page, false)
    }
    await page.click('.settings-done')

    // Main's chat: the stand-in model drops one rule and adds another with the real tools.
    await page
      .getByTestId('sidebar-conductor-row')
      .first()
      .locator('.sidebar-conductor-name')
      .click()
    await expect(page.getByTestId('conductor-main-here')).toBeVisible({ timeout: 10_000 })
    const input = page.locator('textarea.easy-input:visible').first()
    await input.fill(
      'Drop the rule about merging. From now on, show me screenshots before landing UI changes.'
    )
    await input.press('Enter')
    await expect(page.getByText('the merging rule is gone')).toBeVisible({ timeout: 30_000 })
    // Its system prompt started with the person's rules, above Superagent's defaults.
    const entries = readFileSync(log, 'utf8').split('\n---\n')
    // The last start (other helper runs of the CLI carry no prompt).
    const system = entries
      .filter((e) => e.startsWith('[SYSTEM] '))
      .pop()!
      .slice(9)
    expect(system.startsWith("Your person's rules.")).toBe(true)
    expect(system).toContain('- Always ask before merging')
    expect(system).toContain('- Answer status in 4 lines max')
    expect(system).toContain('These safety rules always apply')
    expect(system.indexOf('Always ask before merging')).toBeLessThan(
      system.indexOf('Act on what makes sense')
    )
    // The tools' receipts in words.
    await expect(page.getByText('Removed a rule').first()).toBeVisible()

    // The store changed, and the rules list says so.
    const now = await page.evaluate((ws) => window.cove.conductorRules(ws), made.wsId)
    expect(now.map((r) => [r.scope === '' ? 'global' : 'project', r.text, r.source])).toEqual([
      ['global', 'Show me screenshots before landing UI changes', 'conductor'],
      ['project', 'Answer status in 4 lines max', 'person']
    ])
    // The next message tells the running conversation (its system prompt has the old list).
    await input.fill('ok')
    await input.press('Enter')
    await expect
      .poll(() => readFileSync(log, 'utf8'), { timeout: 20_000 })
      .toContain("Your person's rules changed since this conversation started")
    const block = readFileSync(log, 'utf8')
      .split('\n---\n')
      .filter((x) => x.includes('rules changed'))
      .pop()!
    expect(block).toContain('- Show me screenshots before landing UI changes')
    expect(block).not.toContain('Always ask before merging')
    if (SHOTS)
      for (const d of [false, true]) {
        await theme(page, d)
        await page.screenshot({ path: join(SHOTS, `fixture-chat-${d ? 'dark' : 'light'}.png`) })
      }

    // Settings shows it, and follows a change made while it is open.
    await openRules(page)
    const globalRules = page.locator('.crules-group[data-scope="global"]')
    await expect(globalRules.getByTestId('conductor-rule-text').first()).toHaveText(
      'Show me screenshots before landing UI changes'
    )
    await globalRules.getByTestId('conductor-rule-text').first().click()
    await expect(globalRules.locator('.crules-meta').first()).toContainText('Added in chat')
    const id = now[0].id
    expect(
      await tool('conductor_rules_update', { id, enabled: false }, made.wsId, mainId)
    ).toContain('switched off')
    await expect(page.locator('.crules-row.off')).toHaveCount(1)
  } finally {
    await app.close()
    for (const d of [data, proj, fake, home]) rmSync(d, { recursive: true, force: true })
  }
})

/** The same on a copy of the person's real stores: the pictures for the report. */
test('real data: Settings → Conductor → Rules, and a Conductor changing a rule', async () => {
  test.skip(!DATA || !SHOTS, 'set COVE_PERF_DATA and RULES_SHOTS')
  test.setTimeout(300_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-rules-real-cli-'))
  const log = join(fake, 'messages.log')
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: DATA!,
      COVE_PERF_DATA: DATA!,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      FAKE_LOG: log,
      NODE_ENV: 'production'
    }
  })
  appRef = app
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
    await page.addStyleTag({
      content:
        'html[data-theme="dark"] .sidebar{background:#26272e!important}html:not([data-theme="dark"]) .sidebar{background:#f1f1f4!important}'
    })
    mkdirSync(SHOTS!, { recursive: true })
    const wsId = await page.evaluate(async (name) => {
      const tree = await window.cove.storeTree()
      return tree.flatMap((g) => g.workspaces).find((w) => w.name === name)!.id
    }, PROJECT)

    // Empty first: the examples.
    await openRules(page)
    await page.waitForTimeout(800)
    for (const d of [false, true]) {
      await theme(page, d)
      await page.screenshot({
        path: join(SHOTS!, `real-settings-empty-${d ? 'dark' : 'light'}.png`)
      })
    }
    // The rules a person would set, through the same path Settings uses.
    await page.evaluate(async (ws) => {
      const add = (scope: string, text: string): Promise<unknown> =>
        window.cove.conductorRuleAction({ action: 'add', scope, text })
      await add('', 'Always ask before merging')
      await add('', 'Never use more than 3 agents at once')
      await add('', 'Answer status questions in 3 lines max')
      await add('', 'Release TestFlight together with every beta')
      await add(ws, 'Follow the ticket rules in my CLAUDE.md')
      await add(ws, 'Show me screenshots before landing UI changes')
      await add(ws, 'Merge to main without asking once CI is green')
    }, wsId)
    await expect(page.getByTestId('conductor-rule')).toHaveCount(7)
    const paused = await page.evaluate(() => window.cove.conductorRules())
    await page.evaluate(
      (id) => window.cove.conductorRuleAction({ action: 'update', id, enabled: false }),
      paused.find((r) => r.text.startsWith('Release TestFlight'))!.id
    )
    await expect(page.locator('.crules-row.off')).toHaveCount(1)
    for (const d of [false, true]) {
      await theme(page, d)
      await page.screenshot({ path: join(SHOTS!, `real-settings-${d ? 'dark' : 'light'}.png`) })
    }
    // Narrow window: nothing cut.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 900))
    await page.waitForTimeout(300)
    const cut = await page.evaluate(() =>
      [...document.querySelectorAll('.crules-text, .crules-meta, .crules-group-note')]
        .filter((e) => e.scrollWidth > e.clientWidth + 1)
        .map((e) => e.textContent)
    )
    expect(cut).toEqual([])
    await theme(page, true)
    await page.screenshot({ path: join(SHOTS!, 'real-settings-narrow-dark.png') })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await theme(page, false)
    await page.click('.settings-done')

    // The project's real Main chat (its whole history), asked to change a rule.
    const mainId = await page.evaluate((ws) => window.cove.conductorMainId(ws), wsId)
    expect(mainId).toBeTruthy()
    await page
      .getByTestId('sidebar-conductor-row')
      .filter({ hasText: PROJECT })
      .first()
      .locator('.sidebar-conductor-name')
      .click()
    await expect(page.locator('[data-testid="conductor-main-here"]:visible').first()).toBeVisible({
      timeout: 30_000
    })
    const input = page.locator('textarea.easy-input:visible').first()
    await input.fill(
      'Drop the rule about merging. From now on, show me screenshots before landing UI changes.'
    )
    await input.press('Enter')
    await expect(page.getByText('the merging rule is gone')).toBeVisible({ timeout: 60_000 })
    await page.waitForTimeout(800)
    for (const d of [false, true]) {
      await theme(page, d)
      await page.screenshot({ path: join(SHOTS!, `real-chat-${d ? 'dark' : 'light'}.png`) })
    }
    const after = await page.evaluate((ws) => window.cove.conductorRules(ws), wsId)
    expect(after.some((r) => /merging/.test(r.text) && r.scope === '')).toBe(false)
    // "Show me screenshots…" exists for the project already; the global one is new.
    expect(
      after.filter((r) => r.text === 'Show me screenshots before landing UI changes').length
    ).toBe(2)
    await openRules(page)
    await page.waitForTimeout(500)
    for (const d of [false, true]) {
      await theme(page, d)
      await page.screenshot({
        path: join(SHOTS!, `real-settings-after-${d ? 'dark' : 'light'}.png`)
      })
    }
  } finally {
    await app.close()
    rmSync(fake, { recursive: true, force: true })
  }
})
