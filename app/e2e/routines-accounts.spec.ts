import { test, expect, _electron as electron } from '@playwright/test'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Routines switch account by themselves (2026-12-02: WD-313 / WD-299 prod monitors "failed ·
 * You've hit your weekly limit"). A stand-in `claude` answers per account from a plan file:
 *   weekly → the CLI's limit words as a failed result; ok → answers.
 * Run: a routine whose default account is out → the run carries on on the other account
 * (--resume + the carry-on), no failure, one quiet line; every account out → "skipped".
 *
 * Fixture: a fresh data folder. Real data: COVE_PERF_DATA=<copy> is cloned (cp -c) and its own
 * routines are used; ROUTINE_SHOTS=<dir> saves light/dark pictures; launched through quiet-launch.
 */
const TOKEN_A = 'sk-ant-oat01-' + 'e2e'.repeat(12) + 'aaaaaa'
const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) { console.log('Limit test'); process.exit(0) }
if (!args.includes('-p')) process.exit(0)
const tok = process.env.CLAUDE_CODE_OAUTH_TOKEN
const who = tok ? tok.slice(-6) : 'login'
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
const ri = args.indexOf('--resume')
const resumed = ri >= 0 ? args[ri + 1] : null
const sid = resumed || 's-' + Math.random().toString(36).slice(2, 8)
let input = ''
process.stdin.on('data', (c) => (input += c))
process.stdin.on('end', () => {
  const plan = JSON.parse(fs.readFileSync(process.env.FAKE_PLAN, 'utf8'))[who] || 'ok'
  fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ who, resumed, text: input.slice(0, 80) }) + '\\n')
  out({ type: 'system', subtype: 'init', session_id: sid })
  out({ type: 'assistant', session_id: sid, message: { role: 'assistant', model: 'claude-fable-5-2', content: [{ type: 'text', text: 'Looking at prod on ' + who }] } })
  if (plan === 'weekly') {
    out({ type: 'result', subtype: 'success', is_error: true, session_id: sid, result: "You've hit your weekly limit · resets 12pm (Europe/Berlin)" })
    return
  }
  out({ type: 'result', subtype: 'success', is_error: false, session_id: sid, result: 'All green on ' + who, usage: { input_tokens: 100, output_tokens: 20 } })
})
`

test('routines: switch account on a limit, skip when every account is out', async () => {
  test.setTimeout(240_000)
  const real = process.env.COVE_PERF_DATA
  const shots = process.env.ROUTINE_SHOTS
  const fake = mkdtempSync(join(tmpdir(), 'cove-rt-fake-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-rt-home-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-rt-proj-'))
  const data = mkdtempSync(join(tmpdir(), 'cove-rt-data-'))
  const planFile = join(fake, 'plan.json')
  const runLog = join(fake, 'runs.jsonl')
  const plan = (p: Record<string, string>): void => writeFileSync(planFile, JSON.stringify(p))
  plan({ login: 'weekly', aaaaaa: 'ok' })
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  writeFileSync(join(proj, 'README.md'), '# e2e\n')
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  if (real) {
    for (const f of ['cove.db', 'transcripts.sqlite'])
      if (existsSync(join(real, f))) execFileSync('cp', ['-c', join(real, f), join(data, f)])
  }
  const sql = (q: string): string =>
    execFileSync('sqlite3', [join(data, 'cove.db'), q])
      .toString()
      .trim()
  const HOUR = 3_600_000

  const launch = async () => {
    const out = join(__dirname, '..', 'out', 'main')
    const entry = join(out, 'quiet-launch.cjs')
    copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
    const app = await electron.launch({
      args: [entry],
      env: {
        ...process.env,
        COVE_E2E_QUIET: '1',
        COVE_USER_DATA: data,
        ...(real ? {} : { COVE_E2E_PROJECT: proj }),
        COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
        FAKE_LOG: runLog,
        FAKE_PLAN: planFile,
        HOME: home,
        TZ: 'Europe/Berlin',
        NODE_ENV: 'production'
      }
    })
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 30_000 })
    await page.setViewportSize({ width: 1440, height: 900 })
    return { app, page }
  }
  const shoot = async (page: import('@playwright/test').Page, name: string): Promise<void> => {
    if (!shots) return
    mkdirSync(shots, { recursive: true })
    for (const dark of [false, true]) {
      await page.evaluate(
        (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
        dark
      )
      await page.waitForTimeout(250)
      await page.screenshot({ path: join(shots, `${name}-${dark ? 'dark' : 'light'}.png`) })
    }
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
  }

  try {
    let { app, page } = await launch()
    let ws: string
    if (real) {
      const rows = sql('SELECT id, workspaceId FROM routines ORDER BY nextRunAt LIMIT 1')
      ws = rows.split('|')[1] ?? ''
    } else {
      ws = await page.evaluate(async (p) => {
        const list = await window.cove.dotProjects()
        return list.find((x) => x.path === p)?.id ?? list[0].id
      }, proj)
    }
    await page.evaluate((t) => window.cove.accountsAddClaude('Second account', t), TOKEN_A)
    await app.close()

    // The monitor that failed on the limit (what the user's screenshot shows).
    const now = Date.now()
    const wsPath = real ? sql(`SELECT path FROM workspaces WHERE id='${ws}'`) || proj : proj
    sql(`DELETE FROM routines WHERE id IN ('rt-a', 'rt-b')`)
    for (const [id, text, every] of [
      ['rt-a', 'WD-313 prod monitoring (hourly): read-only checks', 1],
      ['rt-b', 'WD-299 prod monitoring (every 4 h): read-only checks', 4]
    ] as const)
      sql(
        `INSERT INTO routines (id, workspaceId, workspacePath, prompt, intervalMs, enabled, nextRunAt, lastRunAt, lastRunStatus, lastRunSummary, runCount, lastRunTokens)
         VALUES ('${id}', '${ws}', '${wsPath}', '${text}', ${every * HOUR}, 1, ${now + every * HOUR}, ${now - 3 * HOUR}, 'error', 'You''ve hit your weekly limit · resets 12pm (Europe/Berlin) · out of usage credits', 7, 0)`
      )
    ;({ app, page } = await launch())
    const open = async (): Promise<void> => {
      await page.getByTestId('sidebar-routines').click()
      await expect(page.getByTestId('routines-overview')).toBeVisible()
    }
    await open()
    const card = (id: string) => page.locator(`[data-routine-id="${id}"]`)
    await expect(card('rt-a')).toContainText('hit your weekly limit')
    await shoot(page, '1-before-failed')

    // 1. The default account is out: the run carries on on the other, nothing fails.
    plan({ login: 'weekly', aaaaaa: 'ok' })
    await page.evaluate(() =>
      window.cove.routinesRunNow(
        document.querySelector<HTMLElement>('[data-routine-id="rt-a"]')!.dataset.routineId!
      )
    )
    await expect(card('rt-a'))
      .toContainText('last just now: ok', { timeout: 60_000 })
      .catch(async () => {
        await expect(card('rt-a')).toContainText(/last .*: ok/, { timeout: 30_000 })
      })
    await expect(card('rt-a').locator('.rov-error')).toHaveCount(0)
    const runs = readFileSync(runLog, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
      // the app's own model-list probe is not a run
      .filter((r) => !r.text.startsWith('{'))
    expect(runs.map((r) => r.who)).toEqual(['login', 'aaaaaa'])
    expect(runs[0].resumed).toBeNull()
    expect(runs[1].resumed).toBeTruthy() // the same conversation, carried on
    expect(runs[1].text).toContain('cut off by a usage limit')
    const steps = JSON.parse(sql("SELECT lastRunTranscript FROM routines WHERE id='rt-a'")) as {
      text?: string
    }[]
    expect(steps.filter((s) => s.text?.startsWith('↻'))).toHaveLength(1)
    expect(sql("SELECT lastRunStatus FROM routines WHERE id='rt-a'")).toBe('ok')
    await shoot(page, '2-after-switched')

    // 2. Every account out: skipped, not failed, due again after the reset.
    plan({ login: 'weekly', aaaaaa: 'weekly' })
    await page.evaluate(() => window.cove.routinesRunNow('rt-b'))
    await expect(card('rt-b').getByTestId('routine-skipped')).toContainText(
      /^All accounts out · next try after /,
      { timeout: 60_000 }
    )
    expect(sql("SELECT lastRunStatus FROM routines WHERE id='rt-b'")).toBe('skipped')
    expect(Number(sql("SELECT nextRunAt FROM routines WHERE id='rt-b'"))).toBeGreaterThan(
      Date.now() + 10_000
    )
    await expect(card('rt-b').locator('.rov-error')).toHaveCount(0)
    await shoot(page, '3-all-out-skipped')
    await app.close()
  } finally {
    for (const d of [data, proj, fake, home]) rmSync(d, { recursive: true, force: true })
  }
})
