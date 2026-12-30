import { test, expect, _electron as electron } from '@playwright/test'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * A Conductor whose Claude stays silent, in the times of 2026-12-30 08:09 (a failed try after 328 s, a new process
 * answers in 59 s). About seven minutes of real time, so only with SILENT_REAL=1. SILENT_SHOTS=<dir>: light and dark.
 */
const SHOTS = process.env.SILENT_SHOTS
const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.1.358 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (args[0] === 'mcp' || args[0] === 'update' || !args.includes('stream-json')) process.exit(0)
const out = (o) => process.stdout.write(JSON.stringify({ session_id: 's-1', parent_tool_use_id: null, ...o }) + '\\n')
const note = (o) => fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ pid: process.pid, at: Date.now(), ...o }) + '\\n')
out({ type: 'system', subtype: 'init', model: 'claude-opus-5-6', tools: [] })
let got = []
const begin = () => {
  out({ type: 'system', subtype: 'status', status: 'requesting' })
  if (!fs.existsSync(process.env.FAKE_LOG + '.silent')) {
    fs.writeFileSync(process.env.FAKE_LOG + '.silent', '1')
    for (const s of [328, 554, 851, 907]) setTimeout(() => out({ type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 4, retry_delay_ms: 500, error_status: null, error: 'unknown' }), s * 1000)
    return
  }
  setTimeout(() => {
    out({ type: 'assistant', message: { id: 'a1', role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'text', text: 'Both are answered now.' }] } })
    out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', duration_api_ms: 900, user_message_uuids: got })
  }, 59000)
}
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const m = JSON.parse(buf.slice(0, nl)); buf = buf.slice(nl + 1)
    if (m.type === 'control_request' && m.request.subtype === 'initialize') out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } })
    if (m.type !== 'user') continue
    note({ text: [].concat(m.message.content).map((p) => p.text || p).join('') })
    got.push(m.uuid)
    if (got.length === 1) begin()
  }
})
`

test('a silent Claude: said after two minutes, tried again after five and a half, both messages answered once', async () => {
  test.skip(!process.env.SILENT_REAL, 'takes seven minutes: SILENT_REAL=1')
  test.setTimeout(12 * 60_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-silent-'))
  const [data, proj, home] = ['data', 'proj', 'home'].map((d) => join(tmp, d))
  for (const d of [data, proj, join(home, '.claude')]) mkdirSync(d, { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  writeFileSync(join(proj, 'README.md'), '# e2e\n')
  writeFileSync(join(tmp, 'claude'), FAKE)
  chmodSync(join(tmp, 'claude'), 0o755)
  const entry = join(__dirname, '..', 'out', 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', entry],
    env: {
      ...process.env, COVE_E2E_QUIET: '1', COVE_NO_GIT_FETCH: '1', COVE_USER_DATA: data, COVE_E2E_PROJECT: proj,
      COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'), COVE_E2E_CODEX_BIN: '/usr/bin/false', COVE_E2E_AGY_BIN: '/usr/bin/false',
      FAKE_LOG: join(tmp, 'log'), HOME: home, NODE_ENV: 'production'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.evaluate(async () => {
      for (const [k, v] of [['cove.onboarded', '1'], ['cove.sidebarCollapsed', '0'], ['cove.connectionsOffered', '1']]) localStorage.setItem(k, v)
      await window.cove.conductorEnable((await window.cove.storeTree()).flatMap((g) => g.workspaces).find((w) => w.path.endsWith('/proj'))!.id, [])
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    await page.getByTestId('sidebar-conductor-row').first().locator('.sidebar-conductor-name').click()
    const input = page.locator('textarea.easy-input:visible').first()
    const say = async (text: string): Promise<void> => { await input.fill(text); await input.press('Enter') }
    const shoot = async (name: string): Promise<void> => {
      if (!SHOTS) return
      mkdirSync(SHOTS, { recursive: true })
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
        await page.waitForTimeout(250)
        await page.screenshot({ path: join(SHOTS, `${name}-${theme}.png`) })
      }
    }
    const from = Date.now()
    const min = (): string => ((Date.now() - from) / 60_000).toFixed(1)
    const visible = (t: string | RegExp) => page.getByText(t).locator('visible=true')
    await say('How is the release going?')
    await expect(visible(/No answer from Claude for 2 min yet/).first()).toBeVisible({ timeout: 150_000 })
    console.log('said after', min(), 'min')
    await page.waitForTimeout(5000)
    await shoot('1-silent')
    await say('And the tests?')
    await expect(visible(/No answer from Claude for 5 min\. Trying again/).first()).toBeVisible({ timeout: 5 * 60_000 })
    console.log('tried again after', min(), 'min')
    await shoot('2-again')
    await expect(visible('Both are answered now.').first()).toBeVisible({ timeout: 120_000 })
    console.log('answered after', min(), 'min')
    await page.waitForTimeout(1500)
    await shoot('3-answered')
    await expect(visible(/Trying again|min yet/)).toHaveCount(0)
    const got = readFileSync(join(tmp, 'log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { pid: number; text: string })
    const last = got.filter((g) => g.pid === got.at(-1)!.pid).map((g) => g.text)
    console.log(got.map((g) => `${g.pid} ${g.text.slice(-40).replace(/\n/g, ' ')}`).join('\n'))
    expect(last.map((t) => /release going\?$/.test(t) ? 1 : /the tests\?$/.test(t) ? 2 : 0)).toEqual([1, 2])
  } finally {
    await app.close()
  }
})
