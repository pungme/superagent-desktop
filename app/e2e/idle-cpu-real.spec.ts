import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, writeFileSync, chmodSync, existsSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * Idle CPU of the whole app with a big Conductor open, on a COPY of the real stores (COVE_PERF_DATA,
 * cloned here). The project's closed agents are reopened in the clone (IDLE_MIN live agents), three
 * are set running by a stand-in `claude`, then the app's main + renderer + GPU processes are timed
 * over IDLE_SECONDS (default 30) from their CPU time (ps). IDLE_OUT=<build folder under app/>
 * (default out; out-before for an older build), IDLE_PROJECT (default wepush), IDLE_DARK=1.
 * Prints "IDLE-CPU <label> main=.. renderer=.. gpu=.. other=.. (percent of one core)".
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.IDLE_OUT ?? 'out'
const PROJECT = process.env.IDLE_PROJECT ?? 'wepush'
const SECONDS = Number(process.env.IDLE_SECONDS ?? 30)

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-c', model: 'claude-opus-5-5', tools: [] })
let n = 0
process.stdin.on('data', () => {
  n++
  out({ type: 'assistant', session_id: 's-c', message: { id: 'a' + n, role: 'assistant', model: 'claude-opus-5-5',
    content: [{ type: 'text', text: 'Reading the code before changing anything.' }] } })
})
setInterval(() => {}, 1000)
`

test.skip(!DATA, 'set COVE_PERF_DATA')

function cpuSeconds(s: string): number {
  // ps time: [[h:]m:]s.cc  (or d-hh:mm:ss)
  const parts = s.trim().split(/[:]/).map(Number)
  let t = 0
  for (const p of parts) t = t * 60 + p
  return t
}

function snapshot(): Map<number, { cmd: string; cpu: number }> {
  const txt = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,time=,command='], { encoding: 'utf8' })
  const rows = txt
    .split('\n')
    .map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/))
    .filter((m): m is RegExpMatchArray => !!m)
  return new Map(
    rows.map((m) => [Number(m[1]), { cmd: m[4], cpu: cpuSeconds(m[3]), ppid: Number(m[2]) }] as never)
  )
}

function tree(root: number): number[] {
  const txt = execFileSync('/bin/ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8' })
  const kids = new Map<number, number[]>()
  for (const l of txt.split('\n')) {
    const m = l.trim().match(/^(\d+)\s+(\d+)$/)
    if (m) kids.set(Number(m[2]), [...(kids.get(Number(m[2])) ?? []), Number(m[1])])
  }
  const all = [root]
  for (let i = 0; i < all.length; i++) all.push(...(kids.get(all[i]) ?? []))
  return all
}

test('real data: idle CPU with a big Conductor open', async () => {
  test.setTimeout(400_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-idle-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const data = mkdtempSync(join(tmpdir(), 'cove-idle-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    if (existsSync(join(DATA!, f))) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  execFileSync('/usr/bin/sqlite3', [
    join(data, 'cove.db'),
    'UPDATE chats SET conductorClosedAt = NULL WHERE conductorParentId IS NOT NULL'
  ])
  const app = await electron.launch({
    args: [join(__dirname, '..', OUT, 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_MCP_URL_FILE: join(fake, 'mcp-url.txt'),
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      NODE_ENV: 'production'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900)).catch(() => undefined)
    await page.reload()
    await page.waitForFunction(() => !!document.querySelector('.sidebar'), null, { timeout: 60_000 })
    await page.waitForTimeout(3000)
    await page.screenshot({ path: join(tmpdir(), 'idle-cpu-first.png') })
    if (process.env.IDLE_DARK)
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
    const info = await page.evaluate(async (name) => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!
      const st = (await window.cove.conductorGet(w.id))!
      const live = st.sessions.filter((s) => s.status !== 'closed')
      return { live: live.length, quiet: live.filter((s) => s.status === 'idle').map((s) => s.chatId) }
    }, PROJECT)
    for (const id of info.quiet.slice(0, 3))
      await page.evaluate(([c]) => void window.cove.conductorSend(c, 'Keep going.'), [id])
    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows
      .filter({ hasText: PROJECT })
      .first()
      .locator('.sidebar-conductor-name')
      .evaluate((el) => (el as HTMLElement).click())
    await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, {
      timeout: 30_000
    })
    await page.mouse.move(5, 5)
    // Settle: startup work (sweeps, first reads) is not idle.
    await page.waitForTimeout(25_000)
    const shown = await page.locator('[data-testid=conductor-session]:visible').count()
    const anims = await page.evaluate(() => {
      const c: Record<string, number> = {}
      for (const a of document.getAnimations()) {
        const k = (a as CSSAnimation).animationName ?? a.constructor.name
        c[k] = (c[k] ?? 0) + 1
      }
      return c
    })
    console.log('IDLE-ANIMS ' + JSON.stringify(anims))
    if (process.env.IDLE_TRACE) {
      const cdp = await page.context().newCDPSession(page)
      const events: Array<{ name: string; ph: string; dur?: number; tid: number; pid: number; args?: unknown }> = []
      cdp.on('Tracing.dataCollected', (d: { value: typeof events }) => events.push(...d.value))
      await cdp.send('Profiler.enable')
      await cdp.send('Profiler.start')
      await cdp.send('Tracing.start', {
        categories: 'devtools.timeline,disabled-by-default-devtools.timeline,blink,cc',
        transferMode: 'ReportEvents'
      } as never)
      await page.waitForTimeout(10_000)
      const done = new Promise<void>((r) => cdp.once('Tracing.tracingComplete', () => r()))
      await cdp.send('Tracing.end')
      await done
      const { profile } = (await cdp.send('Profiler.stop')) as never as { profile: unknown }
      writeFileSync(join(tmpdir(), 'idle-cpu-profile.json'), JSON.stringify(profile))
      const by: Record<string, { n: number; us: number }> = {}
      for (const e of events) {
        if (e.ph !== 'X' || !e.dur) continue
        const b = (by[e.name] ??= { n: 0, us: 0 })
        b.n++
        b.us += e.dur
      }
      const top = Object.entries(by)
        .sort((x, y) => y[1].us - x[1].us)
        .slice(0, 40)
        .map(([k, v]) => `${k} n=${v.n} ms=${(v.us / 1000).toFixed(0)}`)
      console.log('IDLE-TRACE\n' + top.join('\n'))
    }
    const pids = tree(app.process().pid!)
    const a = snapshot()
    const t0 = Date.now()
    await page.waitForTimeout(SECONDS * 1000)
    const b = snapshot()
    const dt = (Date.now() - t0) / 1000
    const sum = { main: 0, renderer: 0, gpu: 0, other: 0 }
    for (const pid of pids) {
      const x = a.get(pid)
      const y = b.get(pid)
      if (!x || !y) continue
      const pct = ((y.cpu - x.cpu) / dt) * 100
      const c = y.cmd
      if (pid === app.process().pid) sum.main += pct
      else if (/--type=renderer/.test(c)) sum.renderer += pct
      else if (/--type=gpu/.test(c)) sum.gpu += pct
      else sum.other += pct
    }
    const f = (n: number): string => n.toFixed(1)
    console.log(
      `IDLE-CPU ${OUT} agents=${info.live} cards=${shown} main=${f(sum.main)} renderer=${f(sum.renderer)} gpu=${f(sum.gpu)} other=${f(sum.other)} (percent of one core over ${dt.toFixed(0)}s, load ${execFileSync('/usr/sbin/sysctl', ['-n', 'vm.loadavg'], { encoding: 'utf8' }).trim()})`
    )
  } finally {
    await app.close().catch(() => undefined)
  }
})
