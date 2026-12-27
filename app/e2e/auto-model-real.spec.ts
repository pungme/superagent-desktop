import { test, expect, _electron as electron, type Page, type Locator } from '@playwright/test'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * Auto in the Model menu on a COPY of the real stores (COVE_PERF_DATA, cloned per run; AUTO_SHOTS keeps
 * pictures, AUTO_PROJECT the Conductor to open, default wepush). The stand-in claude reports the model
 * it is started or set to. A new chat on Auto runs a typo on Haiku; the Conductor on Auto keeps its own
 * model; a pick by hand wins; and the menu shows the CLI's new list after the CLI changed under it.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.AUTO_SHOTS
const PROJECT = process.env.AUTO_PROJECT ?? 'wepush'

const MODELS = [
  ['default', 'Default (recommended)', 'Fable 5.2 · For your toughest challenges'],
  ['opus', 'Opus 5.5', 'For complex work and everyday tasks'],
  ['fable', 'Fable 5.2', 'For your toughest challenges'],
  ['sonnet', 'Sonnet 5.5', 'Most efficient for simpler tasks'],
  ['haiku', 'Haiku 5.5', 'Fastest for quick answers']
].map(([value, displayName, description]) => ({ value, displayName, description }))

function fakeClaude(log: string): string {
  return `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.325 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
const i = args.indexOf('--model')
const asked = i >= 0 ? args[i + 1] : ''
const ids = { opus: 'claude-opus-5-5', fable: 'claude-fable-5-2', sonnet: 'claude-sonnet-5-5', haiku: 'claude-haiku-5-5' }
let model = ids[asked] || 'claude-fable-5-2'
const flag = (n) => { const k = args.indexOf(n); return k >= 0 ? args[k + 1] : undefined }
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ at: Date.now(), pid: process.pid, asked, model, resume: flag('--resume'), mcp: (flag('--mcp-config') || '').slice(-60), cwd: process.cwd() }) + '\\n')
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  for (const line of buf.split('\\n').slice(0, -1)) {
    try {
      const m = JSON.parse(line)
      if (m.type === 'user') {
        // While the flag is there an Opus run falls back to Sonnet, as the CLI does when Opus is unavailable.
        if (fs.existsSync(${JSON.stringify(log)} + '.opus-out') && model === 'claude-opus-5-5') model = 'claude-sonnet-5-5'
        fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ at: Date.now(), pid: process.pid, turn: model, text: String(JSON.stringify(m.message).slice(0, 120)) }) + '\\n')
        process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', model, session_id: 'pick-1', tools: [], mcp_servers: [] }) + '\\n')
        process.stdout.write(JSON.stringify({ type: 'assistant', message: { id: 'm' + Date.now(), role: 'assistant', model, content: [{ type: 'text', text: 'Answered on ' + model }] }, session_id: 'pick-1' }) + '\\n')
        process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok', session_id: 'pick-1', duration_ms: 10, duration_api_ms: 10, num_turns: 1 }) + '\\n')
      }
      if (m.type === 'control_request' && m.request && m.request.subtype === 'set_model') {
        model = ids[m.request.model] || m.request.model || model
        process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } }) + '\\n')
      }
      if (m.type === 'control_request' && m.request && m.request.subtype === 'initialize')
        process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { models: ${JSON.stringify(MODELS)} } } }) + '\\n')
    } catch {}
  }
  buf = buf.split('\\n').pop()
})
process.stdin.on('end', () => process.exit(0))
setInterval(() => {}, 1000)
`
}

test.skip(!DATA, 'set COVE_PERF_DATA')

function quietEntry(): string {
  const to = join(__dirname, '..', 'out', 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), to)
  return to
}

test('real data: Auto picks by the task, says why, and a pick by hand wins', async () => {
  test.setTimeout(300_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-auto-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const fake = mkdtempSync(join(tmpdir(), 'cove-auto-fake-'))
  const log = join(fake, 'runs.log')
  writeFileSync(join(fake, 'claude'), fakeClaude(log))
  chmodSync(join(fake, 'claude'), 0o755)
  if (OUT) mkdirSync(OUT, { recursive: true })
  const app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', quietEntry()],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      NODE_ENV: 'production'
    }
  })
  const report: string[] = []
  const runs = (): { pid?: number; cwd?: string; asked?: string; model?: string; turn?: string }[] =>
    existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.e2e', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { state: 'attached', timeout: 60_000 })
    const theme = (dark: boolean): Promise<void> =>
      page.evaluate((d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'), dark)
    const shoot = async (p: Page, name: string): Promise<void> => {
      if (!OUT) return
      for (const dark of [false, true]) {
        await theme(dark)
        await p.waitForTimeout(300)
        await p.screenshot({ path: join(OUT, `${name}-${dark ? 'dark' : 'light'}.png`) })
      }
      await theme(false)
    }
    await page.evaluate(async (name) => {
      const tree = await window.cove.storeTree()
      if (tree.flatMap((g) => g.workspaces).some((x) => x.name === name)) return
      const st = (await window.cove.spacesList()) as { spaces: { id: string }[] }
      for (const sp of st.spaces) {
        await window.cove.spacesSwitch(sp.id)
        const t = await window.cove.storeTree()
        if (t.flatMap((g) => g.workspaces).some((x) => x.name === name)) return
      }
    }, PROJECT)

    const rowOf = (scope: Locator): Locator =>
      scope.locator('.easy-control-btn').filter({ has: page.locator('.easy-control-key', { hasText: /^Model$/ }) })
    const open = async (scope: Locator): Promise<void> => {
      await page.waitForTimeout(800)
      if (!(await rowOf(scope).isVisible())) await scope.locator('.easy-input-agent').first().click()
      await expect(rowOf(scope)).toBeVisible({ timeout: 15_000 })
    }
    const item = (scope: Locator, label: string): Locator =>
      scope.locator('.easy-control-menu .easy-control-item').filter({
        has: page.locator('.easy-control-item-label', { hasText: new RegExp(`^${label}$`) })
      })
    const says = (scope: Locator): Promise<string> => rowOf(scope).locator('.easy-control-val').innerText()

    // 1. The Conductor: Auto is for its agents, it keeps its own model.
    const row = page.getByTestId('sidebar-conductor-row').filter({ hasText: PROJECT }).first()
    await expect(row).toBeAttached({ timeout: 30_000 })
    await page.waitForTimeout(1500)
    await row.evaluate((el) => (el as HTMLElement).click())
    const main = page.locator('[data-conductor-main]').filter({ visible: true }).first()
    await expect(main).toBeVisible({ timeout: 30_000 })
    await open(main)
    await rowOf(main).click()
    await expect(item(main, 'Auto')).toContainText('New agents each get a model')
    await expect(item(main, 'Sonnet 5.5')).toBeVisible()
    await shoot(page, 'conductor-menu')
    // The CLI updates itself while the app runs: the menu shows its new list the next time it opens.
    writeFileSync(join(fake, 'claude'), fakeClaude(log).replaceAll('Sonnet 5.5', 'Sonnet 5.6'))
    await rowOf(main).click()
    await rowOf(main).click()
    await expect(item(main, 'Sonnet 5.6')).toBeVisible({ timeout: 15_000 })
    report.push('after the CLI changed, the open app lists Sonnet 5.6')
    await rowOf(main).click()

    // 2. A new chat on Auto: a typo goes to the small model, and the row says so.
    await page.locator('button[aria-label="New chat"]').first().evaluate((el) => (el as HTMLElement).click())
    const chat = page.locator('.easy-chat:visible:not([data-conductor-main])').first()
    await expect(chat.locator('textarea.easy-input')).toBeVisible({ timeout: 30_000 })
    const chatId = (await chat.getAttribute('data-chat-view')) ?? ''
    await open(chat)
    await rowOf(chat).click()
    await item(chat, 'Auto').click()
    await page.waitForTimeout(300)
    if (await chat.locator('.easy-control-menu').isVisible()) await rowOf(chat).click()
    await open(chat)
    expect(await says(chat)).toBe('Auto')
    await chat.locator('textarea.easy-input').fill('Fix the typo in the footer of the start page')
    await chat.locator('textarea.easy-input').press('Enter')
    await expect(chat.getByText('Answered on claude-haiku-5-5')).toBeVisible({ timeout: 40_000 })
    await open(chat)
    await expect.poll(() => says(chat), { timeout: 10_000 }).toBe('Auto · Haiku 5.5')
    await rowOf(chat).click()
    await expect(item(chat, 'Auto')).toContainText('Haiku 5.5: a small task')
    await expect(item(chat, 'Default')).not.toContainText('right now')
    await shoot(page, 'chat-menu')
    // 3. One click on another model overrides it.
    await item(chat, 'Opus 5.5').click()
    await expect.poll(() => says(chat), { timeout: 10_000 }).toBe('Opus 5.5')
    expect(await page.evaluate((id) => window.cove.chatGetModel(id), chatId)).toBe('opus')
    expect(await page.evaluate((id) => window.cove.chatGetAutoPick(id), chatId)).toBeNull()
    report.push(`models asked of the CLI: ${JSON.stringify([...new Set(runs().map((r) => r.asked))])}`)
    expect(runs().some((r) => r.asked === 'auto')).toBe(false)
  } finally {
    console.log(report.join('\n'))
    await app.close()
    for (const d of [data, fake]) rmSync(d, { recursive: true, force: true })
  }
})
