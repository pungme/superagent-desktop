import { test, expect, _electron as electron, type Page, type Locator } from '@playwright/test'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * 2026-12-21, "i cant change to opus?" then "i changed and nothing changed": in the Conductor's box
 * the Model row said Fable 5.2, Opus was picked and the row stayed on Fable 5.2.
 *
 * On a COPY of the real stores (COVE_PERF_DATA, cloned per run; PICK_SHOTS keeps pictures,
 * PICK_PROJECT the Conductor to open, default wepush). The stand-in claude starts on whatever
 * `--model` it is given (Fable when none) and reports it at init, like the real CLI. In the
 * Conductor's box and in a normal chat: run a turn on Fable, pick Opus, and the row says Opus at
 * once, the agent is started with `--model opus`, and the next turn runs on Opus.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.PICK_SHOTS
const PROJECT = process.env.PICK_PROJECT ?? 'wepush'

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

test('real data: picking Opus sticks, shows in the Model row and runs the next turn', async () => {
  test.setTimeout(300_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-pick-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const fake = mkdtempSync(join(tmpdir(), 'cove-pick-fake-'))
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

    const check = async (where: string, scope: Locator, chatId: string, mine: (cwd: string) => boolean): Promise<void> => {
      const row = scope.locator('.easy-control-btn').filter({ has: page.locator('.easy-control-key', { hasText: /^Model$/ }) })
      const rowText = (): Promise<string> => row.locator('.easy-control-val').innerText()
      const open = async (): Promise<void> => {
        await page.waitForTimeout(800)
        if (!(await row.isVisible())) await scope.locator('.easy-input-agent').first().click()
        await expect(row).toBeVisible({ timeout: 15_000 })
      }
      const answers = scope.getByText(/^Answered on /)
      const send = async (text: string): Promise<void> => {
        const had = await answers.count()
        await scope.locator('textarea.easy-input').fill(text)
        await scope.locator('textarea.easy-input').press('Enter')
        await expect.poll(() => answers.count(), { timeout: 30_000 }).toBeGreaterThan(had)
        await page.waitForTimeout(500)
      }
      // Start where the person was: on Fable 5.2, one turn run on it.
      await open()
      await row.click()
      await scope.locator('.easy-control-menu .easy-control-item', { hasText: 'Fable 5.2' }).first().click()
      await page.waitForTimeout(1500)
      await send('which model?')
      await open()
      await expect.poll(rowText, { timeout: 15_000 }).toBe('Fable 5.2')
      report.push(`${where}: before, row says ${await rowText()}`)

      // Pick Opus.
      const before = runs().length
      await row.click()
      await scope.locator('.easy-control-menu .easy-control-item', { hasText: 'Opus 5.5' }).first().click()
      await page.waitForTimeout(600)
      const right = await rowText()
      report.push(`${where}: right after picking Opus, row says ${right}`)
      await page.waitForTimeout(3000)
      report.push(`${where}: 3 s later, row says ${await rowText()}; stored pick ${await page.evaluate((id) => window.cove.chatGetModel(id), chatId)}`)
      expect(right).toBe('Opus 5.5')
      await expect.poll(rowText, { timeout: 5000 }).toBe('Opus 5.5')
      expect(await page.evaluate((id) => window.cove.chatGetModel(id), chatId)).toBe('opus')
      // The next turn runs on Opus.
      await send('and now?')
      // Only this chat's processes: the copy's own Conductor agents resume and run turns too.
      const after = runs().slice(before)
      const starts = after.filter((r) => r.cwd && mine(r.cwd))
      const pids = new Set(starts.map((r) => r.pid))
      const turns = after.filter((r) => r.turn && pids.has(r.pid))
      report.push(`${where}: started after the pick: ${JSON.stringify(starts.map((r) => r.asked))}, its turns: ${JSON.stringify(turns.map((r) => r.turn))}`)
      expect(starts.length).toBeGreaterThan(0)
      expect(starts.every((r) => r.asked === 'opus')).toBe(true)
      expect(turns.map((r) => r.turn)).toEqual(['claude-opus-5-5'])
      await open()
      await expect.poll(rowText, { timeout: 15_000 }).toBe('Opus 5.5')
      report.push(`${where}: after the next turn, row says ${await rowText()}`)
      await shoot(page, `${where}-opus`)

      // What the person hit: Opus is the saved pick but the agent ran Sonnet. Picking Opus again
      // restarts it on Opus and the row says Opus at once, not "Sonnet 5.5" until the next turn.
      writeFileSync(log + '.opus-out', '')
      await send('fall back')
      await expect.poll(rowText, { timeout: 15_000 }).toBe('Sonnet 5.5')
      report.push(`${where}: Opus saved, ran Sonnet: row says ${await rowText()}`)
      rmSync(log + '.opus-out')
      const again = runs().length
      await row.click()
      await scope.locator('.easy-control-menu .easy-control-item', { hasText: 'Opus 5.5' }).first().click()
      await page.waitForTimeout(600)
      report.push(`${where}: Opus picked again, row says ${await rowText()}`)
      expect(await rowText()).toBe('Opus 5.5')
      // The menu as the person saw it: Opus marked, and the row agreeing with it.
      await row.click()
      await shoot(page, `${where}-repick-menu`)
      await row.click()
      await send('and now on opus?')
      const restarted = runs().slice(again)
      const mineAgain = new Set(restarted.filter((r) => r.cwd && mine(r.cwd)).map((r) => r.pid))
      expect(restarted.filter((r) => r.cwd && mine(r.cwd)).every((r) => r.asked === 'opus')).toBe(true)
      expect(restarted.filter((r) => r.turn && mineAgain.has(r.pid)).map((r) => r.turn)).toEqual(['claude-opus-5-5'])
      await expect.poll(rowText, { timeout: 15_000 }).toBe('Opus 5.5')
      report.push(`${where}: after its next turn, row says ${await rowText()}`)

      // The saved pick wins at a start, even when this view still holds another one (a switch of
      // agent, a pick made elsewhere): main moves the chat to Haiku behind the view's back, and the
      // next start runs Haiku.
      await page.evaluate((id) => window.cove.chatSetModel(id, 'haiku'), chatId)
      const behind = runs().length
      // Another mode restarts the agent; the one already chosen does nothing.
      await scope.getByTestId('chat-settings-button').click()
      const mode = scope.getByTestId('setting-mode')
      const was = await mode.getAttribute('data-value')
      await mode.locator('button[aria-pressed="false"]').first().click()
      await expect(mode).not.toHaveAttribute('data-value', was!)
      await scope.getByTestId('chat-settings-button').click()
      await send('which one now?')
      const fresh = runs().slice(behind).filter((r) => r.cwd && mine(r.cwd))
      report.push(`${where}: saved Haiku behind the view, restart asked ${JSON.stringify(fresh.map((r) => r.asked))}`)
      expect(fresh.length).toBeGreaterThan(0)
      expect(fresh.every((r) => r.asked === 'haiku')).toBe(true)
      await page.evaluate((id) => window.cove.chatSetModel(id, 'opus'), chatId)
    }

    // 1. The Conductor's box.
    const conductorRow = page.getByTestId('sidebar-conductor-row').filter({ hasText: PROJECT }).first()
    // The copy may have the sidebar folded: unfold it the way the View menu does.
    await expect(conductorRow).toBeAttached({ timeout: 30_000 })
    await page.waitForTimeout(1500)
    // Folded away in this copy's layout: the row is there, so press it directly.
    await conductorRow.evaluate((el) => (el as HTMLElement).click())
    const main = page.locator('[data-conductor-main]').filter({ visible: true }).first()
    await expect(main.locator('textarea.easy-input')).toBeVisible({ timeout: 30_000 })
    const mainId = await page.evaluate(async (name) => {
      const tree = await window.cove.storeTree()
      const ws = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!
      return (await window.cove.conductorGet(ws.id))!.chatId as string
    }, PROJECT)
    await check('conductor', main, mainId, (cwd) => /\/wepush$/.test(cwd))

    // 2. A normal chat: a new one, found as the chat that was not there before.
    await page.locator('button[aria-label="New chat"]').first().evaluate((el) => (el as HTMLElement).click())
    const chat = page.locator('.easy-chat:visible:not([data-conductor-main])').first()
    await expect(chat.locator('textarea.easy-input')).toBeVisible({ timeout: 30_000 })
    // A new chat is kept once it has a message.
    await chat.locator('textarea.easy-input').fill('hello')
    await chat.locator('textarea.easy-input').press('Enter')
    await expect(chat.getByText(/Answered on /).last()).toBeVisible({ timeout: 30_000 })
    const chatId = (await chat.getAttribute('data-chat-view')) ?? ''
    expect(chatId, 'the new chat id').not.toBe('')
    await check('chat', chat, chatId, (cwd) => cwd.endsWith('/desktop-chat'))
  } finally {
    console.log(report.join('\n'))
    if (OUT) writeFileSync(join(OUT, 'report.txt'), report.join('\n') + '\n')
    await app.close()
  }
})
