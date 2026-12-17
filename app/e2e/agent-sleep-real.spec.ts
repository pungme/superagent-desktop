import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'

/**
 * On a COPY of the person's real stores (COVE_PERF_DATA, never touched): 20+ real Conductor agents
 * are woken with a message, finish their turn, and are put to sleep once idle; one keeps working
 * and stays awake. Measures the agents' memory (sum of RSS) awake and asleep, checks that a woken
 * agent resumes its own real session id, and saves the cards and the setting in light and dark.
 *
 *   COVE_PERF_DATA=<folder with cove.db(+wal,shm), transcripts.sqlite(+wal,shm)>
 *   SLEEP_SHOTS=<folder>        pictures and report.json
 *   SLEEP_PROJECTS=superagent,wepush   projects to take agents from, in order
 *   SLEEP_AGENTS=24             how many agents
 *   SLEEP_HOLD_MB=200           what each stand-in `claude` holds (a real one is 250-350 MB)
 *
 * The chosen agents' folders are pointed at scratch folders IN THE COPY (system sqlite3), so no
 * send can fast-forward or cut anything in the person's real worktrees.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.SLEEP_SHOTS
const PROJECTS = (process.env.SLEEP_PROJECTS ?? 'superagent,wepush').split(',')
const COUNT = Number(process.env.SLEEP_AGENTS ?? 24)
const HOLD_MB = Number(process.env.SLEEP_HOLD_MB ?? 200)
const APP_OUT = join(__dirname, '..', 'out')

const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (args[0] === 'mcp' || args[0] === 'update') process.exit(0)
if (args.includes('text')) { console.log('Header'); process.exit(0) }
const r = args.indexOf('--resume')
const sid = r >= 0 ? args[r + 1] : 's-' + Math.random().toString(36).slice(2)
// Hold memory like a real agent does (touched, so it counts in RSS).
const hold = Buffer.alloc(${HOLD_MB} * 1024 * 1024, 1)
fs.appendFileSync(process.env.FAKE_SPAWNS, JSON.stringify({ pid: process.pid, sid, resumed: r >= 0, held: hold.length }) + '\\n')
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5-5', tools: [] })
const say = (t) => out({ type: 'assistant', session_id: sid, message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: t }] } })
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
    let msg; try { msg = JSON.parse(line) } catch { continue }
    if (msg.type !== 'user') continue
    const text = typeof msg.message.content === 'string' ? msg.message.content : msg.message.content.map((p) => p.text || '').join('')
    fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ sid, text: text.slice(0, 160) }) + '\\n')
    if (text.includes('SLEEPHANG')) { say('Running the full test suite now.'); continue }
    say('Checked: nothing else is left on this one.\\n\\nDONE')
    out({ type: 'result', subtype: 'success', is_error: false, result: 'done', session_id: sid })
  }
})
`

test.skip(!DATA, 'set COVE_PERF_DATA (and SLEEP_SHOTS for pictures)')

type Row = {
  chatId: string
  title: string
  state?: string
  sleeping?: boolean
  ticket: number | null
}
type Spawn = { pid: number; sid: string; resumed: boolean }

function rssMb(pids: number[]): number {
  if (!pids.length) return 0
  let out = ''
  try {
    out = execFileSync('/bin/ps', ['-o', 'rss=', '-p', pids.join(',')], { encoding: 'utf8' })
  } catch (e) {
    out = String((e as { stdout?: string }).stdout ?? '')
  }
  return Math.round(out.split('\n').reduce((n, l) => n + (Number(l.trim()) || 0), 0) / 1024)
}
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
function freeGb(): number {
  const vm = execFileSync('/usr/bin/vm_stat', { encoding: 'utf8' })
  const page = Number(/page size of (\d+)/.exec(vm)?.[1] ?? 16384)
  const n = (k: string): number => Number(new RegExp(`${k}:\\s+(\\d+)`).exec(vm)?.[1] ?? 0)
  return Math.round(((n('Pages free') + n('Pages speculative')) * page) / 1e8) / 10
}

test('real data: 20+ idle agents sleep and free their memory; a message wakes one into its own session', async () => {
  test.setTimeout(600_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-sleep-real-'))
  const data = join(tmp, 'data')
  const home = join(tmp, 'home')
  mkdirSync(data)
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  for (const name of ['cove.db', 'transcripts.sqlite'])
    for (const ext of ['', '-wal', '-shm'])
      if (existsSync(join(DATA!, name + ext)))
        execFileSync('/bin/cp', ['-c', join(DATA!, name + ext), join(data, name + ext)])
  const sql = (q: string): string =>
    execFileSync('/usr/bin/sqlite3', [join(data, 'cove.db'), q], { encoding: 'utf8' }).trim()
  // The open agents with a conversation to resume, project by project.
  const picked: { id: string; sid: string; project: string }[] = []
  for (const p of PROJECTS) {
    const rows = sql(
      `select c.id, c.claudeSessionId from chats c join workspaces w on w.id = c.workspaceId
       where w.name = '${p.replace(/'/g, "''")}' and c.conductorParentId is not null
       and c.conductorClosedAt is null and c.claudeSessionId is not null order by c.updatedAt desc`
    )
    for (const line of rows.split('\n').filter(Boolean)) {
      const [id, sid] = line.split('|')
      if (picked.length < COUNT) picked.push({ id, sid, project: p })
    }
  }
  expect(picked.length).toBeGreaterThanOrEqual(20)
  // Their folders: scratch ones, in the copy only.
  for (const a of picked) {
    const dir = join(tmp, 'wt', a.id.slice(0, 8))
    mkdirSync(dir, { recursive: true })
    sql(`update chats set cwd = '${dir}' where id = '${a.id}'`)
  }
  writeFileSync(join(tmp, 'claude'), FAKE)
  chmodSync(join(tmp, 'claude'), 0o755)
  const log = join(tmp, 'messages.log')
  const spawnsFile = join(tmp, 'spawns.log')
  const spawns = (): Spawn[] =>
    existsSync(spawnsFile)
      ? readFileSync(spawnsFile, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l) as Spawn)
      : []
  if (OUT) mkdirSync(OUT, { recursive: true })
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    // Through quiet-launch.cjs: no native dialog can reach the screen.
    args: [entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'),
      COVE_E2E_SLEEP_MS: '20000',
      COVE_E2E_SLEEP_TICK_MS: '2000',
      FAKE_LOG: log,
      FAKE_SPAWNS: spawnsFile,
      HOME: home,
      NODE_ENV: 'production'
    }
  })
  const report: Record<string, unknown> = { agents: picked.length, holdMbEach: HOLD_MB }
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.theme', 'light')
      for (const k of Object.keys(localStorage))
        if (k.startsWith('cove.conductor.filter:')) localStorage.removeItem(k)
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 90_000 })
    const read = async (): Promise<Row[]> =>
      page.evaluate(async (names) => {
        const tree = await window.cove.storeTree()
        const out: Row[] = []
        for (const n of names) {
          const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === n)
          if (w) out.push(...(((await window.cove.conductorGet(w.id))?.sessions ?? []) as Row[]))
        }
        return out
      }, PROJECTS)
    const mine = async (): Promise<Row[]> => {
      const ids = new Set(picked.map((p) => p.id))
      return (await read()).filter((r) => ids.has(r.chatId))
    }
    const shoot = async (name: string): Promise<void> => {
      if (!OUT) return
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => localStorage.setItem('cove.theme', t), theme)
        await app.evaluate(({ nativeTheme }, t) => {
          nativeTheme.themeSource = t as 'light' | 'dark'
        }, theme)
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
        await page.waitForTimeout(700)
        await page.screenshot({ path: join(OUT, `${name}-${theme}.png`) })
      }
    }
    const openPanel = async (): Promise<void> => {
      const rows = page.getByTestId('sidebar-conductor-row')
      await expect(rows.first()).toBeVisible({ timeout: 60_000 })
      await rows.filter({ hasText: PROJECTS[0] }).first().locator('.sidebar-conductor-name').click()
      await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, {
        timeout: 30_000
      })
      await page.waitForTimeout(1500)
    }

    // At launch none of them has a process: every one of them is asleep.
    const atStart = await mine()
    report.atStart = {
      sleeping: atStart.filter((r) => r.sleeping).length,
      states: atStart.map((r) => r.state)
    }
    report.freeGbAtStart = freeGb()

    // Wake them all; the first keeps working (a running agent never sleeps).
    const hang = picked[0]
    for (const a of picked)
      await page.evaluate(([id, text]) => window.cove.conductorSend(id, text), [
        a.id,
        a === hang ? 'SLEEPHANG run the whole suite.' : 'One quick check, then report.'
      ] as const)
    await expect
      .poll(() => spawns().length, { timeout: 120_000 })
      .toBeGreaterThanOrEqual(picked.length)
    const agentSpawns = (): Spawn[] => spawns().filter((s) => picked.some((p) => p.sid === s.sid))
    await expect.poll(() => agentSpawns().length, { timeout: 60_000 }).toBe(picked.length)
    // Every agent resumed its OWN real conversation.
    for (const a of picked) {
      const s = agentSpawns().find((x) => x.sid === a.sid)
      expect(s?.resumed, `agent ${a.id.slice(0, 8)} resumed ${a.sid}`).toBe(true)
    }
    await expect
      .poll(async () => (await mine()).filter((r) => r.state === 'working').length, {
        timeout: 60_000
      })
      .toBeLessThanOrEqual(1)
    const pids = agentSpawns().map((s) => s.pid)
    await page.waitForTimeout(2000)
    report.awake = {
      processes: pids.filter(alive).length,
      rssMb: rssMb(pids.filter(alive)),
      freeGb: freeGb()
    }
    await openPanel()
    await shoot('1-awake')

    // Idle for the set time (20 s here, 10 min by default): they sleep, the working one does not.
    const hangPid = agentSpawns().find((s) => s.sid === hang.sid)!.pid
    await expect
      .poll(() => pids.filter((p) => p !== hangPid && alive(p)).length, { timeout: 90_000 })
      .toBe(0)
    expect(alive(hangPid)).toBe(true)
    await page.waitForTimeout(3000)
    const after = await mine()
    report.asleep = {
      processes: pids.filter(alive).length,
      rssMb: rssMb(pids.filter(alive)),
      freeGb: freeGb(),
      sleeping: after.filter((r) => r.sleeping).length,
      states: after.map((r) => `${r.ticket}:${r.state}${r.sleeping ? ':zz' : ''}`)
    }
    expect(after.find((r) => r.chatId === hang.id)?.state).toBe('working')
    expect(after.find((r) => r.chatId === hang.id)?.sleeping).toBeFalsy()
    expect(after.filter((r) => r.sleeping).length).toBeGreaterThanOrEqual(picked.length - 1)
    await shoot('2-asleep')
    if (OUT) {
      const panel = page.locator('[data-testid=conductor-panel]:visible')
      await panel.screenshot({ path: join(OUT, '2-asleep-list-dark.png') })
    }

    // A message wakes one: its own session again, and it answers.
    const one = picked[1]
    await page.evaluate((id) => window.cove.conductorSend(id, 'And the footer link too.'), one.id)
    await expect
      .poll(() => agentSpawns().filter((s) => s.sid === one.sid).length, { timeout: 60_000 })
      .toBe(2)
    const again = agentSpawns().filter((s) => s.sid === one.sid)[1]
    expect(again.resumed).toBe(true)
    await expect
      .poll(async () => (await mine()).find((r) => r.chatId === one.id)?.state, { timeout: 30_000 })
      .toBe('done')
    report.woke = { chat: one.id.slice(0, 8), session: one.sid, resumed: again.resumed }

    // The setting.
    if (OUT) {
      await page.evaluate(() =>
        window.dispatchEvent(
          new CustomEvent('cove:open-settings', { detail: { section: 'advanced' } })
        )
      )
      const ctl = page.getByTestId('settings-agent-sleep')
      await expect(ctl).toBeVisible({ timeout: 10_000 })
      await ctl.scrollIntoViewIfNeeded()
      await shoot('3-settings')
    }
    const sleepLines = readFileSync(join(data, 'agents.log'), 'utf8')
      .split('\n')
      .filter((l) => l.includes('why=asleep'))
    report.sleepLogLines = sleepLines.length
    console.log('SLEEP REPORT', JSON.stringify(report, null, 2))
    if (OUT) writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2))
  } finally {
    await app.close().catch(() => undefined)
    rmSync(tmp, { recursive: true, force: true })
  }
})
