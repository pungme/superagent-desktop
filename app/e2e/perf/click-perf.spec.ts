import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Locator,
  type Page
} from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, chmodSync } from 'fs'
import { tmpdir, loadavg } from 'os'
import { execFileSync } from 'child_process'

/**
 * Click latency: how long each everyday click takes to paint its new view, on a copy of a real store.
 *
 *   PERF=1 COVE_PERF_DATA=<folder with copies of cove.db and transcripts.sqlite> \
 *     npx playwright test e2e/perf/click-perf.spec.ts
 *
 * Clicks (PERF_CLICK_RUNS each, default 20): the sidebar's Conductor row from another project's chat,
 * Conductor → an agent, the agent → back, Conductor → a normal chat, that chat → Conductor, the
 * Browser / Files / To-do panes opened and closed with the Conductor on screen, and the Agents list's
 * Closed filter and back.
 *
 * Measured in the page: from the pointerdown's timestamp to the frame that first shows the new view
 * (paint: a task posted from that frame's rAF runs after the frame is drawn), and to interactive
 * (the end of the last long task that is not followed by 300 ms of quiet). React commits are counted
 * through a devtools hook installed before React loads (the work it did per click: commits and
 * components that ran). The main process's event-loop lag is a 10 ms timer's worst lateness.
 *
 * Budgets (asserted with PERF_CLICK_ASSERT=1, which `PERF=1` with real data sets): median < 100 ms
 * and worst < 250 ms per click, with the Mac idle. Report: PERF_CLICK_REPORT=<file.json>.
 * Agents are shown as working (COVE_E2E_FAKE_WORKING) so the lights and progress run as they do when
 * the person is busiest; a stand-in `claude` makes sure nothing is ever really started.
 */
const RUNS = Number(process.env.PERF_CLICK_RUNS || 20)
const MEDIAN_MS = Number(process.env.PERF_CLICK_MEDIAN || 100)
const WORST_MS = Number(process.env.PERF_CLICK_WORST || 250)

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-w', model: 'claude-opus-5-5', tools: [] }) + '\\n')
process.stdin.on('data', () => {})
setInterval(() => {}, 1000)
`

/** In the page, before React loads: count commits and the components that ran in each. */
const HOOK = (): void => {
  const w = window as unknown as Record<string, unknown>
  const st = {
    commits: 0,
    fibers: 0,
    byName: {} as Record<string, number>,
    origins: {} as Record<string, number>,
    byWs: {} as Record<string, Record<string, number>>,
    unmounted: {} as Record<string, number>
  }
  w.__clickPerf = st
  const nameOf = (t: unknown): string => {
    if (!t) return ''
    if (typeof t === 'function')
      return (
        (t as { displayName?: string; name?: string }).displayName ||
        (t as { name: string }).name ||
        ''
      )
    const o = t as { displayName?: string; render?: { name?: string }; type?: unknown }
    return o.displayName || o.render?.name || nameOf(o.type)
  }
  w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    renderers: new Map(),
    inject(r: unknown) {
      ;(this as { renderers: Map<number, unknown> }).renderers.set(1, r)
      return 1
    },
    checkDCE: (): void => undefined,
    onScheduleFiberRoot: (): void => undefined,
    onCommitFiberUnmount: (_id: number, f: { type: unknown }): void => {
      const n = nameOf(f.type)
      if (n) st.unmounted[n] = (st.unmounted[n] ?? 0) + 1
    },
    onPostCommitFiberRoot: (): void => undefined,
    onCommitFiberRoot(_id: number, root: { current: unknown }) {
      st.commits++
      // Components whose function ran in this commit (PerformedWork = 1), and where each re-render
      // started (one that ran while the component above it did not). A subtree React skipped keeps
      // the very same child fibers as before (child === alternate.child) and their old flags, so
      // it is not walked (the rule React DevTools uses).
      type F = {
        child: F | null
        sibling: F | null
        alternate: F | null
        flags: number
        tag: number
        type: unknown
      }
      const isComp = (f: F): boolean =>
        f.tag === 0 || f.tag === 1 || f.tag === 11 || f.tag === 14 || f.tag === 15
      const stack: [F, boolean, string][] = [[root.current as F, false, '']]
      while (stack.length) {
        const [f, parentRan, ws0] = stack.pop()!
        let ran = parentRan
        let ws = ws0
        if (f.tag === 5) {
          const w = (f as unknown as { memoizedProps?: Record<string, string> }).memoizedProps?.[
            'data-ws'
          ]
          if (w && f.type === 'div') ws = w
        }
        if (isComp(f)) {
          ran = (f.flags & 1) === 1
          if (ran) {
            st.fibers++
            if (ws) {
              const b = (st.byWs[ws] ??= {})
              const nm = nameOf(f.type) || '?'
              b[nm] = (b[nm] ?? 0) + 1
            }
            const n = nameOf(f.type) || '?'
            st.byName[n] = (st.byName[n] ?? 0) + 1
            if (!parentRan) st.origins[n] = (st.origins[n] ?? 0) + 1
          }
        }
        if (f.sibling) stack.push([f.sibling, parentRan, ws0])
        if (f.child && (!f.alternate || f.child !== f.alternate.child))
          stack.push([f.child, ran, ws])
      }
    }
  }
}

interface Sample {
  paint: number
  interactive: number
  longTasks: number
  longest: number
  commits: number
  rendered: number
  mainLag: number
}

test('click latency on a real store: Conductor, agents, chats, panes', async () => {
  test.skip(process.env.PERF !== '1', 'set PERF=1')
  test.skip(!process.env.COVE_PERF_DATA, 'set COVE_PERF_DATA (copies of a store in use)')
  test.setTimeout(40 * 60_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-click-'))
  const data = join(tmp, 'data')
  execFileSync('cp', ['-cR', process.env.COVE_PERF_DATA!, data])
  writeFileSync(join(tmp, 'claude'), FAKE)
  chmodSync(join(tmp, 'claude'), 0o755)
  const main = process.env.PERF_APP_MAIN || join(__dirname, '..', '..', 'out', 'main', 'index.js')
  const app = await electron.launch({
    args: [main, '--use-mock-keychain', '--password-store=basic'],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'),
      ...(process.env.PERF_NOT_WORKING === '1' ? {} : { COVE_E2E_FAKE_WORKING: '1' }),
      COVE_NO_GIT_FETCH: '1',
      NODE_ENV: 'production'
    }
  })
  const report: Record<string, unknown> = { build: main, runs: RUNS }
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.e2e', '1')
    })
    await ev(app, ({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => !x.isAlwaysOnTop())!
      w.setSize(1440, 900)
      // A quiet run's window is never shown: paint as if it were on screen.
      w.webContents.setBackgroundThrottling(false)
    })
    await page.context().addInitScript(HOOK)
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 90_000 })
    // The main process: a 10 ms timer; how late it fires is how long main was stuck.
    await ev(app, () => {
      const st = { last: Date.now(), max: 0 }
      setInterval(() => {
        const now = Date.now()
        st.max = Math.max(st.max, now - st.last - 10)
        st.last = now
      }, 10)
      ;(globalThis as unknown as { __lag: typeof st }).__lag = st
    })

    // The project with the most open agents; agents to open; a normal chat of that project.
    const info = await page.evaluate(async () => {
      const over = await window.cove.conductorOverview()
      const top = [...over].sort((a, b) => b.total - a.total)[0]
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g) => g.workspaces).find((x) => x.id === top.workspaceId)!
      const st = (await window.cove.conductorGet(w.id))!
      const live = st.sessions.filter((s) => s.status !== 'closed')
      return {
        ws: w.id,
        name: w.name,
        open: live.length,
        closed: st.sessions.length - live.length,
        agents: live.map((s) => ({ id: s.chatId, msgs: s.messages ?? 0 }))
      }
    })
    report.project = `${info.name}: ${info.open} open agents, ${info.closed} closed`
    console.log('PERFCLICK project', report.project)
    const sidebarRow = page
      .getByTestId('sidebar-conductor-row')
      .filter({ hasText: info.name })
      .first()
      // The name: the middle of the row is the agents' rectangles, each opening its agent.
      .locator('.sidebar-conductor-name')
    // A plain chat of that project and one of another project, from the sidebar.
    const plainRows = page.locator('.sidebar .sidebar-chat-row:not(.sidebar-conductor-row)')
    await expect(plainRows.first()).toBeVisible({ timeout: 30_000 })
    const panel = '[data-testid=conductor-panel] .cd-tree .cr'

    // PERF_CLICK_PROFILE=<dir>: a renderer CPU profile of every click of run PERF_CLICK_PROFILE_RUN (2).
    const profDir = process.env.PERF_CLICK_PROFILE
    const profRun = Number(process.env.PERF_CLICK_PROFILE_RUN || 2) - 1
    let profiling = false
    let lastProfile: unknown = null
    let lastMainProfile: unknown = null
    // Arm before the click; the click; then wait in the page for the view to show.
    const measure = async (
      click: () => Promise<void>,
      show: { sel: string; gone?: string; attr?: [string, string] }
    ): Promise<Sample> => {
      await ev(app, () => {
        ;(globalThis as unknown as { __lag: { max: number } }).__lag.max = 0
      })
      await page.evaluate(() => {
        const w = window as unknown as Record<string, unknown>
        const p = w.__clickPerf as {
          commits: number
          fibers: number
          byName: Record<string, number>
        }
        p.commits = 0
        p.fibers = 0
        p.byName = {}
        ;(p as unknown as { origins: Record<string, number> }).origins = {}
        const lt: { s: number; d: number }[] = []
        const o = new PerformanceObserver((l) => {
          for (const e of l.getEntries()) lt.push({ s: e.startTime, d: e.duration })
        })
        o.observe({ type: 'longtask', buffered: false })
        const arm = { t0: -1, lt, o }
        w.__arm = arm
        window.addEventListener('pointerdown', (e) => (arm.t0 = e.timeStamp), {
          capture: true,
          once: true
        })
      })
      const prof = profiling ? await page.context().newCDPSession(page) : null
      if (prof) {
        await prof.send('Profiler.enable')
        await prof.send('Profiler.setSamplingInterval', { interval: 200 })
        await prof.send('Profiler.start')
      }
      if (prof)
        await ev(app, async () => {
          const g = globalThis as unknown as Record<string, unknown>
          const { Session } = (
            process as unknown as { getBuiltinModule: (m: string) => typeof import('inspector') }
          ).getBuiltinModule('inspector')
          const s = (g.__mainProf as InstanceType<typeof Session>) ?? new Session()
          if (!g.__mainProf) s.connect()
          g.__mainProf = s
          const post = (m: string, a?: object): Promise<unknown> =>
            new Promise((res, rej) => s.post(m, a ?? {}, (e, r) => (e ? rej(e) : res(r))))
          await post('Profiler.enable')
          await post('Profiler.setSamplingInterval', { interval: 200 })
          await post('Profiler.start')
        })
      await click()
      const r = await page.evaluate(
        ({ sel, gone, attr }) =>
          new Promise<Record<string, number>>((resolve) => {
            const w = window as unknown as Record<string, unknown>
            const arm = w.__arm as {
              t0: number
              lt: { s: number; d: number }[]
              o: PerformanceObserver
            }
            const seen = (): boolean => {
              const els = [...document.querySelectorAll(sel)].filter(
                (e) =>
                  (e as HTMLElement).getClientRects().length > 0 &&
                  (!attr || e.getAttribute(attr[0]) === attr[1])
              )
              if (!els.length) return false
              if (gone) {
                const g = [...document.querySelectorAll(gone)].filter(
                  (e) => (e as HTMLElement).getClientRects().length > 0
                )
                if (g.length) return false
              }
              return true
            }
            const start = performance.now()
            const tick = (): void => {
              if (seen()) {
                // Posted from this frame's rAF: runs once the frame is drawn.
                setTimeout(() => {
                  const paint = performance.now()
                  setTimeout(() => {
                    arm.o.disconnect()
                    const t0 = arm.t0 >= 0 ? arm.t0 : start
                    let tti = paint
                    for (const l of [...arm.lt].sort((a, b) => a.s - b.s)) {
                      if (l.s + l.d < t0) continue
                      if (l.s <= tti + 300) tti = Math.max(tti, l.s + l.d)
                    }
                    const p = w.__clickPerf as { commits: number; fibers: number }
                    const inWin = arm.lt.filter((l) => l.s + l.d >= t0 && l.s <= tti)
                    resolve({
                      paint: paint - t0,
                      interactive: tti - t0,
                      longTasks: inWin.length,
                      longest: Math.max(0, ...inWin.map((l) => l.d)),
                      commits: p.commits,
                      rendered: p.fibers
                    })
                  }, 600)
                }, 0)
                return
              }
              if (performance.now() - start > 15_000) {
                resolve({
                  paint: -1,
                  interactive: -1,
                  longTasks: 0,
                  longest: 0,
                  commits: 0,
                  rendered: 0
                })
                return
              }
              requestAnimationFrame(tick)
            }
            requestAnimationFrame(tick)
          }),
        show
      )
      if (prof) {
        lastProfile = (await prof.send('Profiler.stop')).profile
        await prof.detach()
        lastMainProfile = await ev(app, async () => {
          const s = (globalThis as unknown as { __mainProf: import('inspector').Session })
            .__mainProf
          return new Promise((res, rej) =>
            s.post('Profiler.stop', (e, r) => (e ? rej(e) : res(r.profile)))
          )
        })
      }
      const lag = await ev(
        app,
        () => (globalThis as unknown as { __lag: { max: number } }).__lag.max
      )
      if (r.paint < 0) {
        await page.screenshot({ path: join(tmpdir(), `cove-click-fail-${Date.now()}.png`) })
        throw new Error(`never showed: ${JSON.stringify(show)}`)
      }
      return { ...(r as unknown as Sample), mainLag: lag }
    }
    const results: Record<string, Sample[]> = {}
    const byName: Record<string, Record<string, number>> = {}
    const origins: Record<string, Record<string, number>> = {}
    const add = async (name: string, s: Sample): Promise<void> => {
      ;(results[name] ??= []).push(s)
      if (lastProfile && profDir) {
        mkdirSync(profDir, { recursive: true })
        const file =
          name.replace(/[^a-z0-9]+/gi, '-').toLowerCase() +
          (process.env.PERF_CLICK_PROFILE_RUN === 'all'
            ? `-${results[name].length}-${Math.round(s.paint)}ms`
            : '')
        writeFileSync(join(profDir, `${file}.cpuprofile`), JSON.stringify(lastProfile))
        if (lastMainProfile)
          writeFileSync(join(profDir, `main-${file}.cpuprofile`), JSON.stringify(lastMainProfile))
        lastProfile = null
        lastMainProfile = null
      }
      const top = await page.evaluate(() => {
        const p = (
          window as unknown as {
            __clickPerf: { byName: Record<string, number>; origins: Record<string, number> }
          }
        ).__clickPerf
        return { byName: p.byName, origins: p.origins }
      })
      const acc = (byName[name] ??= {})
      for (const [k, v] of Object.entries(top.byName)) acc[k] = (acc[k] ?? 0) + v
      const og = (origins[name] ??= {})
      for (const [k, v] of Object.entries(top.origins)) og[k] = (og[k] ?? 0) + v
    }
    const settle = (): Promise<void> =>
      page.waitForTimeout(Number(process.env.PERF_CLICK_GAP || 400))

    // What opening an agent has to read: its stored transcript (time over IPC, size, parse).
    report.snapshots = await page.evaluate(
      async (ids) => {
        const out: { items: number; mb: number; ipcMs: number; parseMs: number }[] = []
        for (const id of ids) {
          const a = performance.now()
          const { json } = await window.cove.chatLoadSnapshot(id)
          const b = performance.now()
          const items = (JSON.parse(json || '[]') as unknown[]).length
          out.push({
            items,
            mb: Math.round(json.length / 1e5) / 10,
            ipcMs: Math.round(b - a),
            parseMs: Math.round(performance.now() - b)
          })
        }
        return out
      },
      info.agents.slice(0, 6).map((a) => a.id)
    )
    console.log('PERFCLICK snapshots', JSON.stringify(report.snapshots))

    // Open the Conductor once and let start-up reads finish.
    await sidebarRow.click({ timeout: 30_000 })
    await expect(page.locator(`${panel}:visible`).first()).toBeVisible({ timeout: 60_000 })
    await page.waitForTimeout(Number(process.env.PERF_SETTLE_MS || 10_000))
    // A plain chat of another project (for "project → Conductor") and one of this project.
    const otherChat = plainRows.filter({ hasNotText: '§' }).first()
    const cardOpen = (id: string): Locator => // An agent may have two cards (its place in the list, and what needs the person): the first.
      page.locator(`${panel}[data-chat="${id}"] .cr-open`).first()
    const agents = info.agents.filter((a) => a.id)
    const toolbar = (label: string): Locator =>
      page.locator(
        `.workspace-toolbar:visible .toolbar-btn:has(.toolbar-label:text-is("${label}"))`
      )

    // Conductor → another project's Conductor, from the sidebar (the click the person reported as slow).
    // The first pass over a project is cold (its view is not mounted yet); the next ones are warm.
    const switchTo = process.env.PERF_CLICK_SWITCH === '1'
    const switchWs: { id: string; name: string }[] = await page.evaluate(async () => {
      const over = await window.cove.conductorOverview()
      return [...over]
        .sort((a, b) => b.total - a.total)
        .slice(0, 5)
        .map((o) => ({ id: o.workspaceId, name: o.name }))
    })
    const wsRow = (id: string): Locator =>
      page.locator(`[data-testid=sidebar-conductor-row][data-ws="${id}"] .sidebar-conductor-name`)
    const wsShown = (id: string): { sel: string } => ({
      sel: `.workspace-host[data-ws="${id}"] [data-testid=conductor-panel] .cd-tree .cr`
    })
    // PERF_CLICK_CHURN=1: live updates as on a Mac with agents streaming in every project: a step
    // change in a few chats ten times a second (the store's busy), a pushed conductor:changed per
    // project every 1.5 s. Then 10 s on the first Conductor counting which project's tree re-renders.
    const churn = process.env.PERF_CLICK_CHURN === '1'
    if (churn && switchWs.length >= 2) {
      await page.evaluate(
        (ms) => ((window as unknown as { __churnMs: number }).__churnMs = ms),
        Number(process.env.PERF_CHURN_MS || 100)
      )
      await page.evaluate(
        async (wss) => {
          const ids: string[] = []
          for (const w of wss) {
            const st = await window.cove.conductorGet(w)
            // Only each project's Main: a chat that is not mounted has no busy entry (an EasyChat sets
            // it), and inventing one mounts the chat, which clears it, which unmounts it...
            if (st?.chatId) ids.push(st.chatId)
          }
          const store = (
            window as unknown as {
              __store: { getState: () => { setBusy: (id: string, v: object) => void } }
            }
          ).__store
          let n = 0
          setInterval(
            () => {
              for (let k = 0; k < 3; k++) {
                const id = ids[Math.floor(Math.random() * ids.length)]
                store.getState().setBusy(id, {
                  generating: true,
                  turnActive: true,
                  background: 0,
                  step: `step ${n++}`
                })
              }
            },
            (window as unknown as { __churnMs: number }).__churnMs
          )
        },
        switchWs.map((w) => w.id)
      )
      await ev(
        app,
        ({ BrowserWindow }, wss) => {
          const w = BrowserWindow.getAllWindows().find((x) => !x.isAlwaysOnTop())!
          setInterval(() => {
            for (const id of wss) w.webContents.send('conductor:changed', { workspaceId: id })
          }, 1500)
        },
        switchWs.map((w) => w.id)
      )
      await wsRow(switchWs[0].id).click()
      await page.waitForTimeout(Number(process.env.PERF_PREWARM_WAIT || 16_000))
      await page.evaluate(() => {
        ;(window as unknown as { __clickPerf: { byWs: object } }).__clickPerf.byWs = {}
      })
      await page.waitForTimeout(10_000)
      const byWs = await page.evaluate(
        () =>
          (window as unknown as { __clickPerf: { byWs: Record<string, Record<string, number>> } })
            .__clickPerf.byWs
      )
      const rows = Object.entries(byWs).map(([ws, names]) => ({
        ws: ws === switchWs[0].id ? `${ws} (ON SCREEN)` : ws,
        renders: Object.values(names).reduce((a, b) => a + b, 0),
        top: Object.entries(names)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 6)
          .map(([k, v]) => `${k}×${v}`)
          .join(' ')
      }))
      report.idleRenders10s = rows
      // Hidden Conductors take nothing from live updates: before the freeze the hidden trees did
      // three times the work of the one on screen (188k renders in 10 s against 99k).
      const hidden = Object.entries(byWs)
        .filter(([ws]) => ws !== switchWs[0].id)
        .reduce((n, [, names]) => n + Object.values(names).reduce((a, b) => a + b, 0), 0)
      console.log('PERFCLICK hidden renders in 10 s', hidden)
      if (process.env.PERF_CLICK_ASSERT !== '0')
        expect(hidden, 'renders of hidden projects in 10 s of live updates').toBeLessThan(
          Number(process.env.PERF_HIDDEN_RENDERS || 20_000)
        )
      console.log('PERFCLICK renders in 10 s of live updates', JSON.stringify(rows, null, 1))
    }
    if (switchTo && switchWs.length >= 2) {
      console.log('PERFCLICK switch projects', JSON.stringify(switchWs))
      // First pass: cold. Each project once, in order.
      // The app warms the other Conductors by itself when idle (lib/prewarm.ts); give it the time it
      // takes at start-up (PERF_PREWARM_WAIT=0 with localStorage cove.noPrewarm for the old behaviour).
      await page.waitForTimeout(Number(process.env.PERF_PREWARM_WAIT || 16_000))
      let prev = switchWs[0]
      await wsRow(prev.id).click()
      await expect(page.locator(wsShown(prev.id).sel).first()).toBeVisible({ timeout: 60_000 })
      await settle()
      for (const t of switchWs.slice(1)) {
        // PERF_CLICK_PROFILE_COLD=1: profile the cold visits too (their files get the cold name).
        profiling = !!profDir && process.env.PERF_CLICK_PROFILE_COLD === '1'
        await add(
          'Conductor A → B (cold, first visit)',
          await measure(() => wsRow(t.id).click({ force: churn, timeout: 60_000 }), wsShown(t.id))
        )
        await settle()
        prev = t
      }
      const cdp = await page.context().newCDPSession(page)
      await cdp.send('HeapProfiler.enable')
      const sample = async (label: string): Promise<Record<string, number>> => {
        await cdp.send('HeapProfiler.collectGarbage')
        const h = (await cdp.send('Runtime.getHeapUsage')) as { usedSize: number }
        const nodes = await page.evaluate(() => document.getElementsByTagName('*').length)
        const m = { heapMB: Math.round(h.usedSize / 1e5) / 10, domNodes: nodes }
        console.log('PERFCLICK memory', label, JSON.stringify(m))
        return m
      }
      const drift: Record<string, number>[] = [{ run: 0, ...(await sample('start')) }]
      report.drift = drift
      for (let i = 0; i < RUNS; i++) {
        if (i > 0) drift.push({ run: i, ...(await sample(`after ${i} round trips`)) })
        profiling = !!profDir && (process.env.PERF_CLICK_PROFILE_RUN === 'all' || i === profRun)
        // Round trips between warm projects: the biggest one and the others, both ways.
        for (let k = 0; k < switchWs.length; k++) {
          const t = switchWs[(k + 1) % switchWs.length]
          await add(
            k === 0 || (k + 1) % switchWs.length === 0
              ? 'Conductor A → B (warm, largest project involved)'
              : 'Conductor A → B (warm)',
            await measure(() => wsRow(t.id).click({ force: churn, timeout: 60_000 }), wsShown(t.id))
          )
          await settle()
        }
      }
    }
    if (switchTo) {
      const un = await page.evaluate(
        () =>
          (window as unknown as { __clickPerf: { unmounted: Record<string, number> } }).__clickPerf
            .unmounted
      )
      report.unmountedDuringRun = Object.entries(un)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 12)
      console.log('PERFCLICK unmounted components', JSON.stringify(report.unmountedDuringRun))
    }
    if (switchTo && process.env.PERF_HEAP_SNAPSHOT) {
      const cdp2 = await page.context().newCDPSession(page)
      const chunks: string[] = []
      cdp2.on('HeapProfiler.addHeapSnapshotChunk', (e: { chunk: string }) => chunks.push(e.chunk))
      await cdp2.send('HeapProfiler.collectGarbage')
      await cdp2.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false })
      writeFileSync(process.env.PERF_HEAP_SNAPSHOT, chunks.join(''))
    }
    // PERF_SWITCH_SHOTS=<folder>: the Conductor each switch lands on, light and dark.
    if (switchTo && process.env.PERF_SWITCH_SHOTS) {
      mkdirSync(process.env.PERF_SWITCH_SHOTS, { recursive: true })
      for (const dark of [false, true]) {
        await page.evaluate((d) => {
          const t = d ? 'dark' : 'light'
          localStorage.setItem('cove.theme', t)
          window.cove.setTheme?.(t)
          document.documentElement.setAttribute('data-theme', t)
        }, dark)
        // Reload so every surface reads the theme as at start-up.
        await page.reload()
        await page.waitForSelector('.sidebar', { timeout: 90_000 })
        for (const [n, t] of switchWs.slice(0, 2).entries()) {
          await wsRow(t.id).click()
          await expect(page.locator(wsShown(t.id).sel).first()).toBeVisible()
          await page.waitForTimeout(800)
          await page.screenshot({
            path: join(
              process.env.PERF_SWITCH_SHOTS,
              `switch-${n + 1}-${dark ? 'dark' : 'light'}.png`
            )
          })
        }
      }
    }
    for (let i = 0; i < (process.env.PERF_CLICK_ONLY === 'switch' ? 0 : RUNS); i++) {
      profiling = !!profDir && (process.env.PERF_CLICK_PROFILE_RUN === 'all' || i === profRun)
      // PERF_ONLY_PANES=1 skips 1-5 (older builds lack their test ids: used to bisect the panes).
      if (!process.env.PERF_ONLY_PANES) {
        // 1. A chat of another project → this project's Conductor (sidebar).
        await otherChat.click()
        await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(0)
        await settle()
        await add('sidebar → Conductor', await measure(() => sidebarRow.click(), { sel: panel }))
        await settle()
        if (process.env.PERF_SIDEBAR_ONLY) continue
        // 2. Conductor → an agent (a different one each run, the longest transcripts first).
        const a = agents[i % agents.length]
        if (!(await cardOpen(a.id).count())) continue
        await add(
          'Conductor → open agent',
          await measure(() => cardOpen(a.id).click(), {
            sel: `[data-testid=agent-docked-chat][data-desk="${a.id}"] .easy-msg`
          })
        )
        await settle()
        // 2b. The opened agent → another agent, from the fleet strip (one not opened lately).
        const b = agents[(i + 10) % agents.length]
        const chip = page.locator(
          `.cd-view:not(.cd-out) [data-testid=fleet-chip][data-chat="${b.id}"]`
        )
        if (b.id !== a.id && (await chip.count())) {
          await add(
            'open agent → another agent',
            await measure(() => chip.click(), {
              sel: `[data-testid=agent-docked-chat][data-desk="${b.id}"] .easy-msg`
            })
          )
          await settle()
        }
        // 3. The opened agent → back to the list.
        await add(
          'open agent → back',
          // The list sliding in (the agent's view slides out over 240 ms, by design).
          await measure(() => page.getByTestId('conductor-inspector-back').click(), {
            sel: '[data-testid=conductor-panel] .cd-view:not(.cd-out) .cd-tree .cr'
          })
        )
        await settle()
        // 4. Conductor → a normal chat; 5. that chat → Conductor.
        await add(
          'Conductor → normal chat',
          await measure(() => otherChat.click(), {
            sel: '.workspace-view:not(.docked) .chat-mount .easy-msg',
            gone: '[data-testid=conductor-panel]'
          })
        )
        await settle()
        await add(
          'normal chat → Conductor',
          await measure(() => sidebarRow.click(), { sel: panel })
        )
        await settle()
      }
      // 6. The panes, opened and closed with the Conductor on screen.
      for (const [label, sel] of [
        ['Browser', '.browser-pane'],
        ['Files', '.file-tree'],
        ['Todo', '.board-panel']
      ] as const) {
        const btn = toolbar(label)
        if (!(await btn.count())) continue
        // A real store can have the pane saved open (the person left it up): start from closed.
        if (await btn.first().evaluate((b) => b.classList.contains('on'))) {
          await btn.first().click()
          await expect(page.locator(`${sel}:visible`)).toHaveCount(0)
          await settle()
        }
        await add(
          `${label} open`,
          await measure(() => btn.first().click(), { sel: `${sel}, .cd-compact-col` })
        )
        await settle()
        await add(
          `${label} close`,
          await measure(() => btn.first().click(), { sel: panel, gone: sel })
        )
        await settle()
      }
      // 7. The Agents list: Closed, then back to Active. Several Conductor desks stay mounted, so the
      // test id matches 4 buttons: take the visible one. At 1440 px the filter is a menu (a select).
      const vis = (id: string): Locator => page.locator(`[data-testid="${id}"]:visible`).first()
      const pick = async (f: 'closed' | 'active'): Promise<void> => {
        const seg = vis(`conductor-filter-${f}`)
        if (await seg.count()) await seg.click()
        else await vis('conductor-filter-menu').selectOption(f)
      }
      if (
        (await vis('conductor-filter-closed').count()) ||
        (await vis('conductor-filter-menu').count())
      ) {
        await add(
          'Agents → Closed',
          await measure(() => pick('closed'), { sel: `${panel}.closed, .cd-tree .cd-empty` })
        )
        await settle()
        await add(
          'Closed → Active',
          await measure(() => pick('active'), { sel: `${panel}:not(.closed)` })
        )
        await settle()
      }
      console.log('PERFCLICK run', i + 1, 'load', loadavg()[0].toFixed(1))
    }

    const table: Record<string, unknown>[] = []
    for (const [name, xs] of Object.entries(results)) {
      const q = (k: keyof Sample): number[] => xs.map((x) => x[k]).sort((p, r) => p - r)
      const med = (v: number[]): number => Math.round(v[Math.floor(v.length / 2)])
      const max = (v: number[]): number => Math.round(v[v.length - 1])
      const topNames = Object.entries(byName[name] ?? {})
        .sort((p, r) => r[1] - p[1])
        .slice(0, 6)
        .map(([k, v]) => `${k}×${Math.round(v / xs.length)}`)
      table.push({
        click: name,
        n: xs.length,
        paintMedian: med(q('paint')),
        paintP95: Math.round(q('paint')[Math.min(xs.length - 1, Math.ceil(xs.length * 0.95) - 1)]),
        paintWorst: max(q('paint')),
        interactiveMedian: med(q('interactive')),
        interactiveWorst: max(q('interactive')),
        longTasksMedian: med(q('longTasks')),
        longestTask: max(q('longest')),
        commitsMedian: med(q('commits')),
        componentsMedian: med(q('rendered')),
        mainLagWorst: max(q('mainLag')),
        top: topNames.join(' '),
        startedBy: Object.entries(origins[name] ?? {})
          .sort((p, r) => r[1] - p[1])
          .slice(0, 8)
          .map(([k, v]) => `${k}×${Math.round((v / xs.length) * 10) / 10}`)
          .join(' ')
      })
    }
    report.load = loadavg().map((x) => Math.round(x * 10) / 10)
    report.table = table
    console.log('PERFCLICK', JSON.stringify(report, null, 1))
    if (process.env.PERF_CLICK_REPORT)
      writeFileSync(process.env.PERF_CLICK_REPORT, JSON.stringify(report, null, 2))
    if (process.env.PERF_CLICK_ASSERT !== '0') {
      for (const r of table) {
        // Conductor → Conductor: the person's "switching is super slow". Budgets for a Mac that is
        // busy with other agents (load > cores/2 is normal here); idle numbers are about 40% lower.
        const sw = String(r.click).startsWith('Conductor A → B')
        const cold = String(r.click).includes('cold')
        const med = sw ? Number(process.env.PERF_SWITCH_MEDIAN || (cold ? 250 : 150)) : MEDIAN_MS
        const worst = sw ? Number(process.env.PERF_SWITCH_WORST || 500) : WORST_MS
        expect.soft(r.paintMedian as number, `${r.click}: median paint`).toBeLessThan(med)
        expect.soft(r.paintWorst as number, `${r.click}: worst paint`).toBeLessThan(worst)
      }
    }
  } finally {
    await app.close()
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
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

export type { Page }
