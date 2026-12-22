import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * An interrupt of ours is one quiet line and one process (2026-12-22, "why i got this a lot now?").
 * The stand-in claude ends the way the real one did: the cut turn's failed result, then the messages
 * queued in it start a turn of their own, whose failed result comes with the SIGINT. That second one
 * used to make the window say "hit an error" or send a silent "continue" to the dying run, which came
 * back as a second process on the same conversation.
 *
 * With COVE_PERF_DATA (a data_copy folder, cloned per run) it runs in a real project's Conductor
 * (INT_PROJECT, default opencrew); every folder in the clone is pointed at a scratch one and HOME is a
 * stand-in, so nothing real is started or touched. INT_SHOTS=<dir> saves light and dark.
 * COVE_APP_OUT runs an older build.
 */
const DATA = process.env.COVE_PERF_DATA
const SHOTS = process.env.INT_SHOTS
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const PROJECT = process.env.INT_PROJECT ?? 'opencrew'

const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (args[0] === 'mcp' || args[0] === 'update' || !args.includes('stream-json')) process.exit(0)
const r = args.indexOf('--resume')
const sid = r >= 0 ? args[r + 1] : 's-' + process.pid
const note = (o) => fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ pid: process.pid, sid, ...o }) + '\\n')
note({ start: true })
const out = (o) => process.stdout.write(JSON.stringify({ session_id: sid, ...o }) + '\\n')
out({ type: 'system', subtype: 'init', model: 'claude-opus-5-5', tools: [] })
let ms = 0
const failed = () => out({ type: 'result', subtype: 'error_during_execution', is_error: true, duration_api_ms: (ms += 900) })
let busy = false
let queue = []
const take = (text) => {
  if (text.includes('BUSY')) {
    busy = true
    out({ type: 'assistant', message: { id: 'm' + process.pid, role: 'assistant', model: 'claude-opus-5-5', content: [
      { type: 'text', text: 'Watching the build.' },
      { type: 'tool_use', id: 'tu' + process.pid, name: 'Bash', input: { command: 'gh run watch 123', description: 'Watch the build' } } ] } })
    return
  }
  out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'On it, picked up from your last message.' }] } })
  out({ type: 'result', subtype: 'success', is_error: false, result: 'done', duration_api_ms: (ms += 900) })
}
process.on('SIGINT', () => {
  if (busy) failed()
  setTimeout(() => process.exit(0), 200)
})
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
    let m; try { m = JSON.parse(line) } catch { continue }
    if (m.type === 'control_request' && m.request.subtype === 'interrupt') {
      if (!busy) continue
      busy = queue.length > 0
      queue = []
      failed()
    }
    if (m.type !== 'user') continue
    const text = [].concat(m.message.content).map((p) => p.text || p).join('')
    note({ text })
    if (busy) queue.push(text)
    else take(text)
  }
})
`

type Line = { pid: number; sid: string; start?: boolean; text?: string }

test('interrupt with quick messages: one process, each message once, no error line', async () => {
  test.setTimeout(150_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-int-'))
  const [data, proj, home] = ['data', 'proj', 'home'].map((d) => join(tmp, d))
  for (const d of [data, proj, join(home, '.claude')]) mkdirSync(d, { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  writeFileSync(join(proj, 'README.md'), '# e2e\n')
  writeFileSync(join(tmp, 'claude'), FAKE)
  chmodSync(join(tmp, 'claude'), 0o755)
  const log = join(tmp, 'log')
  const lines = (): Line[] =>
    existsSync(log)
      ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Line)
      : []
  if (DATA) {
    for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(DATA, f), join(data, f)])
    execFileSync('/usr/bin/sqlite3', [
      join(data, 'cove.db'),
      `update chats set provider='claude', cwd=case when cwd is null then null else '${proj}' end;
       update workspaces set path='${proj}';
       update kv set value=coalesce((select nullif(spaceId,'') from workspaces where name='${PROJECT}'),'default')
         where key='space.active';`
    ])
  }
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_NO_GIT_FETCH: '1',
      COVE_USER_DATA: data,
      ...(DATA ? {} : { COVE_E2E_PROJECT: proj }),
      COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'),
      COVE_E2E_AGY_BIN: '/usr/bin/false',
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
      localStorage.setItem('cove.sidebarCollapsed', '0')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    if (!DATA)
      await page.evaluate(async () => {
        const tree = await window.cove.storeTree()
        await window.cove.chatCreate(tree.flatMap((g) => g.workspaces).find((w) => w.path.endsWith('/proj'))!.id)
      })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    if (DATA)
      await page
        .getByTestId('sidebar-conductor-row')
        .filter({ hasText: PROJECT })
        .first()
        .locator('.sidebar-conductor-name')
        .click()
    else await page.locator('.sidebar-item').filter({ hasText: 'proj' }).first().click()
    const input = page.locator('textarea.easy-input:visible').first()
    const say = async (text: string, key = 'Enter'): Promise<void> => {
      await input.fill(text)
      await input.press(key)
    }
    const alive = (sid: string): number =>
      new Set(
        lines()
          .filter((l) => l.sid === sid)
          .map((l) => l.pid)
          .filter((pid) => {
            try {
              return process.kill(pid, 0)
            } catch {
              return false
            }
          })
      ).size
    const got = (text: string): Line[] => lines().filter((l) => l.text?.includes(text))

    for (const round of [1, 2]) {
      await say(`BUSY-${round} watch the build`)
      await expect.poll(() => got(`BUSY-${round}`).length, { timeout: 30_000 }).toBe(1)
      const old = got(`BUSY-${round}`)[0]
      await expect(page.locator('.easy-step-now:visible').first()).toBeVisible({ timeout: 15_000 })
      await say(`EARLIER-${round} the invite should be seamless`)
      await expect.poll(() => got(`EARLIER-${round}`).length).toBe(1)
      await say(`TAKEOVER-${round} suggest people they work with`, 'Meta+Enter')
      await say(`TAKEOVER-${round} suggest people they work with`, 'Meta+Enter')
      await say(`QUICK-${round} and an email invite`)
      await page.waitForTimeout(6000)
      /** How often the new run was given it. */
      const toNew = (text: string): number =>
        lines()
          .filter((l) => l.pid !== old.pid)
          .reduce((n, l) => n + (l.text ?? '').split(text).length - 1, 0)
      const seen = {
        processes: alive(old.sid),
        earlier: toNew(`EARLIER-${round}`),
        // The same words sent twice are two messages.
        takeover: toNew(`TAKEOVER-${round}`),
        quick: toNew(`QUICK-${round}`),
        toOld: lines().filter((l) => l.pid === old.pid && new RegExp(`(TAKEOVER|QUICK)-${round}`).test(l.text ?? '')).length,
        continues: lines().filter((l) => /(^|\n)continue$/.test(l.text ?? '')).length,
        errors: await page
          .locator('.easy-msg:visible, .easy-system:visible')
          .filter({ hasText: /hit an error partway|Send “continue”|could not finish the turn.*Reconnecting|disconnected before/ })
          .count()
      }
      console.log(`round ${round}`, JSON.stringify(seen))
      if (SHOTS && round === 1) {
        mkdirSync(SHOTS, { recursive: true })
        for (const theme of ['light', 'dark']) {
          await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
          await page.waitForTimeout(300)
          await page.screenshot({ path: join(SHOTS, `interrupt-${DATA ? 'real' : 'plain'}-${theme}.png`) })
        }
      }
      expect.soft(seen).toEqual({ processes: 1, earlier: 1, takeover: 2, quick: 1, toOld: 0, continues: 0, errors: 0 })
      await expect(page.locator('.easy-msg:visible', { hasText: 'Interrupted — picking up' }).last()).toBeVisible()
    }
    // "Stop and answer" beside the step: the waiting messages, once, and nothing else.
    await say('BUSY-3 watch the build')
    await expect.poll(() => got('BUSY-3').length, { timeout: 30_000 }).toBe(1)
    await say('WAITING-3 how far is it?')
    await page.getByRole('button', { name: 'Stop and answer' }).last().click()
    await page.waitForTimeout(6000)
    const runs = got('WAITING-3').map((l) => l.pid)
    expect(runs).toHaveLength(2) // the cut run had it, the new one answers it
    expect(runs[0]).toBe(got('BUSY-3')[0].pid)
    expect(runs[1]).not.toBe(runs[0])
    expect(alive(got('BUSY-3')[0].sid)).toBe(1)
    // Quitting ends what runs.
    const pids = [...new Set(lines().map((l) => l.pid))]
    await app.close()
    await expect
      .poll(() => pids.filter((p) => { try { return process.kill(p, 0) } catch { return false } }).length, { timeout: 8000 })
      .toBe(0)
  } finally {
    await app.close().catch(() => undefined)
  }
})

test('live: a real Claude answers what was sent before the takeover, the takeover and what follows', async () => {
  test.skip(process.env.CLAUDE_LIVE !== '1', 'set CLAUDE_LIVE=1 (spends a few tokens)')
  test.setTimeout(180_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-int-live-'))
  const proj = join(tmp, 'proj')
  mkdirSync(proj)
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_NO_GIT_FETCH: '1',
      COVE_USER_DATA: join(tmp, 'data'),
      COVE_E2E_PROJECT: proj,
      NODE_ENV: 'production'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(async () => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
      localStorage.setItem('cove.connectionsOffered', '1')
      const tree = await window.cove.storeTree()
      await window.cove.chatCreate(tree.flatMap((g) => g.workspaces).find((w) => w.path.endsWith('/proj'))!.id)
    })
    await page.reload()
    await page.locator('.sidebar-item').filter({ hasText: 'e2e-project' }).first().click()
    const input = page.locator('textarea.easy-input:visible').first()
    const say = async (text: string, key = 'Enter'): Promise<void> => {
      await input.fill(text)
      await input.press(key)
    }
    await say('Run exactly this one Bash command in the foreground and wait for it: sleep 45. Then reply "slept".')
    await expect(page.locator('.easy-step-now:visible').first()).toContainText('sleep', { timeout: 60_000 })
    await say('EARLIER: reply with the word apple')
    await page.waitForTimeout(1500)
    await say('Forget the sleep. Reply with the word banana', 'Meta+Enter')
    await say('Also reply with the word cherry')
    // Claude's own bubbles only: the words that asked for it hold the same three.
    const replies = async (): Promise<string> =>
      (await page.locator('.easy-msg.easy-assistant:not(.easy-system):visible').allInnerTexts()).join('\n').toLowerCase()
    await expect
      .poll(replies, { timeout: 90_000 })
      .toMatch(/(?=[\s\S]*apple)(?=[\s\S]*banana)(?=[\s\S]*cherry)/)
    console.log('LIVE', JSON.stringify(await replies()))
    expect((await page.locator('.easy-scroll:visible').first().innerText()).toLowerCase()).not.toMatch(/hit an error partway|reconnecting automatically/)
    if (SHOTS) await page.screenshot({ path: join(SHOTS, 'live-claude.png') })
  } finally {
    await app.close()
  }
})
