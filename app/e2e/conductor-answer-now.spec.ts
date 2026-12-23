import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * A short question must not cost a Conductor the build it is running (2026-12-23, "why does it says
 * interrupted?": "fixed?" cut a test build). The step moves to the background and the question is
 * answered; only a step that cannot move is cut, and Main is told to start it again.
 * INT_SHOTS=<dir>: light and dark. CLAUDE_LIVE=1: the real thing with a real Claude.
 */
const SHOTS = process.env.INT_SHOTS
const MOVED = 'Answering you. The step keeps running meanwhile.'
const PAUSED = 'Paused what it was doing to answer you.'

/** Stands in for claude: one build step; FAKE_MOVES says whether that step can move to the background. */
const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.1.357 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (args[0] === 'mcp' || args[0] === 'update' || !args.includes('stream-json')) process.exit(0)
const r = args.indexOf('--resume')
const sid = r >= 0 ? args[r + 1] : 's-' + process.pid
const note = (o) => fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ pid: process.pid, ...o }) + '\\n')
const out = (o) => process.stdout.write(JSON.stringify({ session_id: sid, ...o }) + '\\n')
const say = (text) => {
  out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'text', text }] } })
  out({ type: 'result', subtype: 'success', is_error: false, result: text, duration_api_ms: 900 })
}
out({ type: 'system', subtype: 'init', model: 'claude-opus-5-6', tools: [] })
let busy = false
let queue = []
process.on('SIGINT', () => process.exit(0))
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const m = JSON.parse(buf.slice(0, nl)); buf = buf.slice(nl + 1)
    if (m.type === 'control_request' && m.request.subtype === 'background_tasks') {
      const moved = process.env.FAKE_MOVES === '1' && busy && m.request.tool_use_id === 'tu1'
      note({ move: m.request.tool_use_id, moved })
      if (moved) {
        out({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'b1', task_type: 'local_bash', description: 'Build the app' }] })
        out({ type: 'system', subtype: 'task_updated', task_id: 'b1', patch: { is_backgrounded: true } })
      }
      out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: moved ? {} : { backgrounded: false } } })
      if (moved) {
        busy = false
        out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'Command was manually backgrounded by user with ID: b1. Output is being written to: /nowhere/b1.output' }] } })
        setTimeout(() => say('Not yet. The fix is written; the test build is still running and I will tell you when it is done.'), 1500)
      }
    }
    if (m.type !== 'user') continue
    const text = [].concat(m.message.content).map((p) => p.text || p).join('')
    note({ text })
    if (text.includes('BUILD')) {
      busy = true
      out({ type: 'assistant', message: { id: 'm1', role: 'assistant', model: 'claude-opus-5-6', content: [
        { type: 'text', text: "The shared packages folder is outdated, so I'm installing this branch's own set." },
        { type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'npm ci && npm run build', description: 'Build the app' } } ] } })
      out({ type: 'system', subtype: 'task_started', task_id: 'b1', tool_use_id: 'tu1', description: 'Build the app', is_backgrounded: false, task_type: 'local_bash' })
    } else if (!busy) say('Not yet. The fix is written. I am starting the test build again now.')
  }
})
`
type Line = { pid: number; text?: string; move?: string; moved?: boolean }

async function main(
  env: Record<string, string>,
  run: (c: { page: Page; proj: string; say: (t: string, key?: string) => Promise<void>; lines: () => Line[]; log: () => string }) => Promise<void>
): Promise<void> {
  const tmp = mkdtempSync(join(tmpdir(), 'cove-int-live-'))
  const [proj, data] = [join(tmp, 'proj'), join(tmp, 'data')]
  mkdirSync(proj)
  writeFileSync(join(tmp, 'claude'), FAKE)
  chmodSync(join(tmp, 'claude'), 0o755)
  const entry = join(__dirname, '..', 'out', 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const fake: Record<string, string> = env.LIVE
    ? {}
    : { COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'), COVE_E2E_AGY_BIN: '/usr/bin/false', FAKE_LOG: join(tmp, 'log') }
  const app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', entry],
    env: { ...process.env, COVE_E2E_QUIET: '1', COVE_NO_GIT_FETCH: '1', COVE_USER_DATA: data, COVE_E2E_PROJECT: proj, NODE_ENV: 'production', ...fake, ...env }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.evaluate(async () => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
      localStorage.setItem('cove.connectionsOffered', '1')
      const tree = await window.cove.storeTree()
      await window.cove.conductorEnable(tree.flatMap((g) => g.workspaces).find((w) => w.path.endsWith('/proj'))!.id, [])
    })
    await page.reload()
    await page.getByTestId('sidebar-conductor-row').first().locator('.sidebar-conductor-name').click()
    const input = page.locator('textarea.easy-input:visible').first()
    await expect(input).toBeVisible({ timeout: 20_000 })
    await run({
      page,
      proj,
      say: async (text, key = 'Enter') => {
        await input.fill(text)
        await input.press(key)
      },
      lines: () =>
        existsSync(join(tmp, 'log'))
          ? readFileSync(join(tmp, 'log'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Line)
          : [],
      log: () => readFileSync(join(data, 'agents.log'), 'utf8')
    })
  } finally {
    await app.close()
  }
}

async function shoot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
    await page.waitForTimeout(400)
    await page.screenshot({ path: join(SHOTS, `${name}-${theme}.png`) })
  }
}
const line = (page: Page, text: string): ReturnType<Page['locator']> =>
  page.locator('[data-testid="system-notice"]:visible').filter({ hasText: text })

for (const how of ['button', 'cmd-enter'] as const)
  test(`the build moves to the background and the question is answered (${how})`, async () => {
    test.setTimeout(90_000)
    await main({ FAKE_MOVES: '1' }, async ({ page, say, lines, log }) => {
      await say('BUILD it and test it')
      await expect(page.locator('.easy-step-now:visible').first()).toContainText('npm ci', { timeout: 30_000 })
      if (how === 'button') {
        await say('fixed?')
        await page.getByRole('button', { name: 'Answer now' }).click()
      } else await say('fixed?', 'Meta+Enter')
      await expect(line(page, MOVED)).toHaveCount(1)
      await expect(page.locator('.easy-msg:visible', { hasText: 'still running' })).toHaveCount(1, { timeout: 15_000 })
      await expect(page.getByText(/running in background/i).first()).toBeVisible()
      // The whole line fits, and the pill counts from the build's own start.
      expect(await line(page, MOVED).getByTestId('system-notice-label').evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true)
      await shoot(page, `moved-${how}`)
      expect(new Set(lines().map((l) => l.pid)).size).toBe(1)
      expect(lines().filter((l) => l.text?.includes('fixed?'))).toHaveLength(1)
      expect(log()).toMatch(new RegExp(`background-step .* why=${how === 'button' ? 'answer-button' : how} moved=true`))
      expect(log()).not.toMatch(/ interrupt /)
    })
  })

test('a step that cannot move is cut, and Main is told to start it again', async () => {
  test.setTimeout(90_000)
  await main({ FAKE_MOVES: '0' }, async ({ page, say, lines, log }) => {
    await say('BUILD it and test it')
    await expect(page.locator('.easy-step-now:visible').first()).toContainText('npm ci', { timeout: 30_000 })
    await say('fixed?')
    // Nobody presses anything: the 30 s rule.
    await expect(line(page, PAUSED)).toHaveCount(1, { timeout: 45_000 })
    await expect(page.locator('.easy-msg:visible', { hasText: 'starting the test build again' })).toHaveCount(1, { timeout: 15_000 })
    await shoot(page, 'paused')
    const next = lines().filter((l) => l.pid !== lines()[0].pid && l.text)
    expect(next.map((l) => l.text!.match(/npm ci && npm run build|fixed\?/g)).flat()).toEqual(['npm ci && npm run build', 'fixed?'])
    expect(log()).toMatch(/ interrupt .* why=30s-rule/)
  })
})

test('live: a real Conductor answers "fixed?" and its build still finishes', async () => {
  test.skip(process.env.CLAUDE_LIVE !== '1', 'set CLAUDE_LIVE=1 (spends a few tokens)')
  test.setTimeout(240_000)
  await main({ LIVE: '1' }, async ({ page, proj, say, log }) => {
    writeFileSync(join(proj, 'build.sh'), 'for i in $(seq 1 16); do sleep 5; echo "step $i of 16"; done\necho built > built.txt\n')
    await say('Do this yourself, no agent: run the Bash command "bash build.sh" in the foreground (timeout 300000) and wait for it. It is our test build. Then tell me the result.')
    await expect(page.locator('.easy-step-now:visible').first()).toContainText('build.sh', { timeout: 90_000 })
    const replies = page.locator('.easy-msg.easy-assistant:not(.easy-system):visible')
    const before = await replies.count()
    const asked = Date.now()
    await say('fixed?')
    await expect(line(page, MOVED)).toHaveCount(1, { timeout: 45_000 })
    await expect.poll(() => replies.count(), { timeout: 40_000 }).toBeGreaterThan(before)
    const answered = Math.round((Date.now() - asked) / 1000)
    const early = !existsSync(join(proj, 'built.txt'))
    await shoot(page, 'live-moved')
    await expect.poll(() => existsSync(join(proj, 'built.txt')), { timeout: 120_000 }).toBe(true)
    await page.waitForTimeout(12_000)
    console.log('ANSWERED', answered, 's, before the build ended:', early, JSON.stringify(await replies.allInnerTexts()))
    console.log(log().split('\n').filter((l) => /background-step|interrupt|start /.test(l)).join('\n'))
    await shoot(page, 'live-done')
    expect(early).toBe(true)
    expect(log()).not.toMatch(/ interrupt /)
  })
})
