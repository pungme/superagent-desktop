import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, writeFileSync, rmSync, readFileSync, existsSync, chmodSync } from 'fs'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'
// In Node (here), the electron package is the path to its binary.
import electronBin from 'electron'

/**
 * The CPU budget: what Superagent costs with many agents, in each state a window is in.
 *
 *   PERF=1 npx playwright test e2e/perf/budget-perf.spec.ts
 *
 * Phases: the Conductor view on screen and focused (every agent shown as working, so the moving lights
 * run), the same window unfocused, the window hidden, and idle on a plain chat. For each: CPU % of
 * every app process (main, renderer, GPU, utility), git processes started, running animations, DOM
 * changes in the panel, main-process timers and watchers. The hidden phase is the budget: all app
 * processes together under PERF_BUDGET_CPU % (default 2) averaged over 60 s, asserted by the second test
 * (no driver attached: Playwright keeps Chromium painting, which is not what a hidden window costs).
 *
 * Data: a synthetic project with PERF_AGENTS worktrees (default 22), or COVE_PERF_DATA = a folder with
 * copies of cove.db and transcripts.sqlite (cloned again for each run, copy-on-write, so the copy is
 * never changed). Nothing here starts an agent or fetches: COVE_E2E_FAKE_WORKING makes open agents
 * read as working, and COVE_NO_GIT_FETCH keeps remotes untouched (the fetch policy is tested in vitest).
 *
 * The run is quiet (no window on screen). A hidden window is "visible" to Chromium for the on-screen
 * phases through setBackgroundThrottling(false), which is what makes Chromium paint and animate.
 */
const PHASE_MS = Number(process.env.PERF_PHASE_MS || 30_000)
const HIDDEN_MS = Number(process.env.PERF_HIDDEN_MS || 60_000)
const BUDGET = Number(process.env.PERF_BUDGET_CPU || 2)

interface Proc {
  pid: number
  type: string
  cpu: number
}

test('CPU budget with many agents: on screen, unfocused, hidden, idle', async () => {
  test.skip(process.env.PERF !== '1', 'set PERF=1')
  test.setTimeout(20 * 60_000)
  const real = process.env.COVE_PERF_DATA
  const tmp = mkdtempSync(join(tmpdir(), 'cove-budget-'))
  const data = join(tmp, 'data')
  const cleanup: string[] = [tmp]
  // A git that writes one line per run, in front of the real one on PATH.
  const bin = join(tmp, 'bin')
  const gitLog = join(tmp, 'git.log')
  execFileSync('mkdir', ['-p', bin])
  const realGit = execFileSync('/usr/bin/which', ['git'], { encoding: 'utf8' }).trim()
  writeFileSync(
    join(bin, 'git'),
    `#!/bin/sh\necho "$1 $2 $3" >> '${gitLog}'\nexec /usr/bin/time -p -a -o '${gitLog}.time' '${realGit}' "$@"\n`
  )
  chmodSync(join(bin, 'git'), 0o755)
  let projectName = 'e2e-project'
  let proj: string | undefined
  const dirs: string[] = []
  if (real) {
    // Copy-on-write clone: instant, no extra disk, and the user's copy stays as it was.
    execFileSync('cp', ['-cR', real, data])
  } else {
    execFileSync('mkdir', ['-p', data])
    proj = mkdtempSync(join(tmpdir(), 'cove-budget-proj-'))
    cleanup.push(proj)
    const g = (...a: string[]): string =>
      execFileSync(realGit, ['-C', proj!, ...a], { encoding: 'utf8' })
    g('init', '-q', '-b', 'main')
    writeFileSync(join(proj, 'a.txt'), 'a\n')
    g('add', '.')
    g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init')
    for (let i = 0; i < Number(process.env.PERF_AGENTS || 22); i++) {
      const d = join(tmpdir(), `cove-budget-wt-${process.pid}-${i}`)
      g('worktree', 'add', '-q', '-b', `s${i}`, d)
      writeFileSync(join(d, `f${i}.txt`), 'x\n')
      dirs.push(d)
      cleanup.push(d)
    }
  }
  const app = await electron.launch({
    args: [join(__dirname, '..', '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      COVE_USER_DATA: data,
      ...(proj ? { COVE_E2E_PROJECT: proj } : {}),
      COVE_E2E_FAKE_WORKING: '1',
      COVE_NO_GIT_FETCH: '1',
      NODE_ENV: 'production'
    }
  })
  const report: Record<string, unknown> = {
    data: real ? 'real (copy)' : `synthetic ${dirs.length}`
  }
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => localStorage.setItem('cove.onboarded', '1'))
    if (!real) {
      await page.evaluate(async (paths) => {
        const tree = await window.cove.storeTree()
        const w = tree.flatMap((gr) => gr.workspaces).find((x) => x.name === 'e2e-project')!
        const ids: string[] = []
        for (const p of paths) {
          const id = await window.cove.chatCreate(w.id, p)
          await window.cove.chatUpdate(id, { title: `Agent ${ids.length}` })
          ids.push(id)
        }
        await window.cove.conductorEnable(w.id, ids)
        const plain = await window.cove.chatCreate(w.id)
        await window.cove.chatUpdate(plain, { title: 'Plain chat' })
      }, dirs)
      await page.reload()
    }
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    // The project with the most open agents.
    const over = await page.evaluate(() => window.cove.conductorOverview())
    const top = [...over].sort((a, b) => b.total - a.total)[0]
    if (top?.name) projectName = top.name
    report.project = `${projectName} (${top?.total ?? '?'} agents)`
    const visible = async (on: boolean): Promise<void> => {
      await ev(
        app,
        ({ BrowserWindow }, v) => {
          const w = BrowserWindow.getAllWindows().find((x) => !x.isAlwaysOnTop())!
          w.webContents.setBackgroundThrottling(!v)
        },
        on
      )
    }
    const focus = async (on: boolean): Promise<void> => {
      await ev(
        app,
        ({ BrowserWindow }, v) => {
          const w = BrowserWindow.getAllWindows().find((x) => !x.isAlwaysOnTop())!
          w.emit(v ? 'focus' : 'blur')
          w.webContents.send('perf:focus', v)
        },
        on
      )
      const cdp = await page.context().newCDPSession(page)
      await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: on })
      await page.evaluate((v) => window.dispatchEvent(new Event(v ? 'focus' : 'blur')), on)
    }
    const row = page.getByTestId('sidebar-conductor-row').filter({ hasText: projectName }).first()
    await row.locator('.sidebar-conductor-name').click({ timeout: 20_000 })
    try {
      await expect(page.locator('.cd-tree:visible').first()).toBeVisible({ timeout: 30_000 })
    } catch (e) {
      await page.screenshot({ path: join(tmpdir(), 'cove-budget-fail.png') })
      throw e
    }
    await page.waitForTimeout(Number(process.env.PERF_SETTLE_MS || 8000)) // let start-up reads settle

    const phases: Record<string, unknown>[] = []
    const run = async (name: string, ms: number): Promise<Record<string, number | string>> => {
      const a = await metrics(app)
      const g0 = gitLines(gitLog)
      const t0 = gitCpu(gitLog + '.time')
      await domStart(page)
      const w0 = wakeupsNow(a.map((p) => p.pid))
      await page.waitForTimeout(ms)
      const b = await metrics(app)
      const pct = (type: string): number => {
        let s = 0
        for (const p of b.filter((x) => x.type === type)) {
          const was = a.find((x) => x.pid === p.pid)?.cpu ?? 0
          s += ((p.cpu - was) / (ms / 1000)) * 100
        }
        return Math.round(s * 10) / 10
      }
      const types = [...new Set(b.map((p) => p.type))]
      const per: Record<string, number> = {}
      for (const t of types) per[t] = pct(t)
      const total = Math.round(Object.values(per).reduce((x, y) => x + y, 0) * 10) / 10
      const gitN = gitLines(gitLog) - g0
      const gitCpuPct = Math.round(((gitCpu(gitLog + '.time') - t0) / (ms / 1000)) * 1000) / 10
      const r = await page.evaluate(() => ({
        hidden: document.visibilityState,
        focused: document.hasFocus(),
        running: document.getAnimations().filter((x) => x.playState === 'running').length,
        cards: document.querySelectorAll('.cd-tree .cr').length
      }))
      const dom = await domEnd(page)
      const res = await ev(app, () => {
        const info =
          (
            process as unknown as { getActiveResourcesInfo?: () => string[] }
          ).getActiveResourcesInfo?.() ?? []
        const n: Record<string, number> = {}
        for (const k of info) n[k] = (n[k] ?? 0) + 1
        return n
      })
      const w1 = wakeupsNow(a.map((p) => p.pid))
      const w = w0 < 0 || w1 < 0 ? -1 : Math.round(((w1 - w0) / (ms / 1000)) * 10) / 10
      const row: Record<string, number | string> = {
        phase: name,
        seconds: ms / 1000,
        totalCpu: total,
        ...Object.fromEntries(Object.entries(per).map(([k, v]) => [`cpu:${k}`, v])),
        gitPerMin: Math.round((gitN / (ms / 60_000)) * 10) / 10,
        gitCpu: gitCpuPct,
        totalWithGit: Math.round((total + gitCpuPct) * 10) / 10,
        runningAnimations: r.running,
        domMutationsPerSec: Math.round((dom / (ms / 1000)) * 10) / 10,
        cards: r.cards,
        docHidden: String(r.hidden),
        docFocused: String(r.focused),
        mainTimers: res.Timeout ?? 0,
        mainFsWatchers: (res.FSEventWrap ?? 0) + (res.StatWatcher ?? 0),
        childProcesses: res.ProcessWrap ?? 0,
        wakeupsPerSec: w
      }
      console.log('PERFBUDGET', JSON.stringify(row))
      phases.push(row)
      return row
    }
    // A quiet run's window was never shown: Chromium sees the page hidden, as with a hidden,
    // minimized or closed window. This is the budget.
    await ev(app, ({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => !x.isAlwaysOnTop())!
      w.emit('hide')
    })
    const hidden = await run('window hidden, Conductor open', HIDDEN_MS)
    await ev(app, ({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => !x.isAlwaysOnTop())!
      w.emit('show')
    })
    await visible(true)
    await focus(true)
    await page.waitForTimeout(2000)
    await run('Conductor on screen, focused', PHASE_MS)
    // PERF_PROBE=1: what each moving part costs, switched off one at a time (focused, on screen).
    if (process.env.PERF_PROBE === '1') {
      const probes: [string, string][] = [
        ...(process.env.PERF_PROBE_ALL === '1'
          ? ([
              ['no wire lights (.cr-flow)', '.cr-flow{display:none!important}'],
              ['no spine light', '.cd-spine-flow{display:none!important}'],
              [
                'no pulsing dots / pills',
                '.cr-live,.cd-pill i,.cr::after{animation:none!important}'
              ]
            ] as [string, string][])
          : []),
        ['nothing moving', '*,*::before,*::after{animation:none!important}'],
        [
          'stepped (about 8 frames a second)',
          '.cd-tree *,.cd-tree *::after{animation-timing-function:steps(3,jump-none)!important}'
        ]
      ]
      for (const [label, css] of probes) {
        const h = await page.addStyleTag({ content: css })
        await page.waitForTimeout(1000)
        await run(`probe: ${label}`, PHASE_MS)
        await h.evaluate((el) => el.remove())
      }
    }
    await focus(false)
    await run('Conductor on screen, unfocused', PHASE_MS)
    await focus(true)
    const plain = page
      .locator('.sidebar-chat-row:not(.sidebar-conductor-row)')
      .filter({ hasText: real ? /./ : 'Plain chat' })
      .first()
    if (await plain.count()) await plain.click()
    await page.waitForTimeout(3000)
    await run('a chat on screen, focused, idle', PHASE_MS)
    // The budget: the window really hidden, as with ⌘H or the window closed, long after start-up.
    // A quiet run's window was never shown, which Chromium counts as visible; so it is shown fully
    // transparent, click-through and unfocused (nothing appears), then hidden for real.
    await visible(false)
    await ev(app, ({ BrowserWindow, BaseWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => !x.isAlwaysOnTop())!
      w.setOpacity(0)
      w.setIgnoreMouseEvents(true)
      BaseWindow.prototype.showInactive.call(w)
    })
    await page.waitForTimeout(1500)
    await ev(app, ({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => !x.isAlwaysOnTop())!
      w.hide()
    })
    await page.waitForTimeout(5000)
    const budget = await run('budget: window hidden for real', HIDDEN_MS)
    report.phases = phases
    const out = process.env.PERF_REPORT
    if (out) writeFileSync(out, JSON.stringify(report, null, 2))
    report.hiddenEarly = hidden.totalCpu
    report.hiddenLater = budget.totalWithGit
    // Reported, not asserted: with Playwright attached Chromium keeps painting a "visible" page, so
    // the budget is asserted by the test below, which runs the app with nobody driving it.
    expect(phases.length).toBeGreaterThan(4)
  } finally {
    await app.close()
    for (const d of cleanup) rmSync(d, { recursive: true, force: true })
  }
})

/** app.evaluate, tried again when Playwright loses the promise to GC (a known Electron flake). */
async function ev<A, R>(
  app: ElectronApplication,
  fn: (e: typeof import('electron'), arg: A) => R | Promise<R>,
  arg?: A
): Promise<R> {
  for (let i = 0; ; i++) {
    try {
      return (await app.evaluate(fn as never, arg as never)) as R
    } catch (e) {
      if (i >= 3 || !String(e).includes('garbage collected')) throw e
    }
  }
}

async function metrics(app: ElectronApplication): Promise<Proc[]> {
  return ev(app, ({ app: a }) =>
    a.getAppMetrics().map((m) => ({
      pid: m.pid,
      type: m.type,
      cpu: (m.cpu as unknown as { cumulativeCPUUsage?: number }).cumulativeCPUUsage ?? 0
    }))
  )
}

function gitLines(file: string): number {
  if (!existsSync(file)) return 0
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).length
}

/** CPU seconds (user + sys) of every git run so far, from /usr/bin/time. */
function gitCpu(file: string): number {
  if (!existsSync(file)) return 0
  let s = 0
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = /^(user|sys)\s+([\d.]+)/.exec(line)
    if (m) s += Number(m[2])
  }
  return s
}

async function domStart(page: Page): Promise<void> {
  await page.evaluate(() => {
    const g = globalThis as unknown as { __mut?: { n: number; o: MutationObserver } }
    g.__mut?.o.disconnect()
    const st = { n: 0, o: new MutationObserver((l) => (st.n += l.length)) }
    st.o.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true
    })
    g.__mut = st
  })
}

async function domEnd(page: Page): Promise<number> {
  return page.evaluate(() => {
    const g = globalThis as unknown as { __mut?: { n: number; o: MutationObserver } }
    const n = g.__mut?.n ?? 0
    g.__mut?.o.disconnect()
    return n
  })
}

/** Cumulative idle wakeups (top's IDLEW) of the given processes, summed. */
function wakeupsNow(pids: number[]): number {
  const args = ['-l', '1', '-stats', 'pid,idlew']
  for (const p of pids) args.push('-pid', String(p))
  try {
    const out = execFileSync('top', args, { encoding: 'utf8', timeout: 20_000 })
    let sum = 0
    for (const line of out.split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)/.exec(line)
      if (m && pids.includes(Number(m[1]))) sum += Number(m[2])
    }
    return sum
  } catch {
    return -1
  }
}

/**
 * The budget as the person meets it: the app running with nobody driving it (no Playwright, which
 * keeps Chromium painting a "visible" page), its window never shown (quiet run), many agents shown as
 * working, idle. CPU of every app process, summed from `ps` over PERF_HIDDEN_MS: under PERF_BUDGET_CPU.
 */
test('CPU budget: idle and hidden, nobody driving', async () => {
  test.skip(process.env.PERF !== '1', 'set PERF=1')
  // A fresh store opens on the onboarding tour (it moves, by design): idle is a store in use.
  test.skip(!process.env.COVE_PERF_DATA, 'set COVE_PERF_DATA (a copy of a store in use)')
  test.setTimeout(10 * 60_000)
  const real = process.env.COVE_PERF_DATA
  const tmp = mkdtempSync(join(tmpdir(), 'cove-budget-bare-'))
  const data = join(tmp, 'data')
  if (real) execFileSync('cp', ['-cR', real, data])
  else execFileSync('mkdir', ['-p', data])
  const { spawn } = await import('child_process')
  // PERF_APP_MAIN: another build to measure the same way (an older one, for a before/after).
  const main = process.env.PERF_APP_MAIN || join(__dirname, '..', '..', 'out', 'main', 'index.js')
  const child = spawn(electronBin as unknown as string, [main], {
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_QUIET: '1',
      COVE_E2E_TRUE_SIGHT: '1',
      COVE_E2E_FAKE_WORKING: '1',
      COVE_NO_GIT_FETCH: '1',
      NODE_ENV: 'production'
    },
    stdio: 'ignore'
  })
  const tree = (): number[] => {
    const out = execFileSync('ps', ['-Ao', 'pid=,ppid='], { encoding: 'utf8' })
    const kids = new Map<number, number[]>()
    for (const l of out.split('\n')) {
      const [p, pp] = l.trim().split(/\s+/).map(Number)
      if (!p) continue
      kids.set(pp, [...(kids.get(pp) ?? []), p])
    }
    const all: number[] = []
    const walk = (p: number): void => {
      all.push(p)
      for (const k of kids.get(p) ?? []) walk(k)
    }
    walk(child.pid!)
    return all
  }
  /** CPU seconds per process (ps `time`), for the given pids that are alive. */
  const cpuSeconds = (pids: number[]): Map<number, number> => {
    const m = new Map<number, number>()
    if (!pids.length) return m
    let out = ''
    try {
      out = execFileSync('ps', ['-o', 'pid=,time=', '-p', pids.join(',')], { encoding: 'utf8' })
    } catch (e) {
      out = String((e as { stdout?: string }).stdout ?? '') // some ended: ps exits 1
    }
    for (const l of out.split('\n')) {
      const r = /^\s*(\d+)\s+(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)/.exec(l)
      if (r) m.set(Number(r[1]), Number(r[2] ?? 0) * 3600 + Number(r[3]) * 60 + Number(r[4]))
    }
    return m
  }
  try {
    await new Promise((r) => setTimeout(r, Number(process.env.PERF_SETTLE_MS || 30_000)))
    const pids = tree()
    const a = cpuSeconds(pids)
    const t0 = Date.now()
    await new Promise((r) => setTimeout(r, HIDDEN_MS))
    // The same processes at both ends (a short-lived child that came or went is not the app idling).
    const b = cpuSeconds(pids)
    let used = 0
    for (const [pid, t] of b) if (a.has(pid)) used += t - a.get(pid)!
    const pct = Math.round((used / ((Date.now() - t0) / 1000)) * 1000) / 10
    console.log(
      'PERFBUDGET',
      JSON.stringify({
        phase: 'idle, hidden, nobody driving',
        processes: pids.length,
        totalCpu: pct
      })
    )
    if (process.env.PERF_REPORT)
      writeFileSync(
        process.env.PERF_REPORT + '.bare.json',
        JSON.stringify({ pct, processes: pids.length })
      )
    expect(pct, `all app processes under ${BUDGET}% CPU`).toBeLessThan(BUDGET)
  } finally {
    // Quit, then wait for it to be gone before its folder is removed (it writes on the way out).
    const gone = new Promise((r) => child.once('exit', r))
    child.kill()
    await Promise.race([gone, new Promise((r) => setTimeout(r, 10_000))])
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
  }
})
