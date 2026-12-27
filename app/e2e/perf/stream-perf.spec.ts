import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  chmodSync,
  existsSync
} from 'fs'
import { tmpdir } from 'os'
import { FAKE, prepareReplays, ev } from './_replay'
import { execFileSync } from 'child_process'

/**
 * The main process under live load: N agents streaming at once, the window open on the Conductor.
 *
 *   PERF=1 COVE_PERF_DATA=<copies of cove.db + transcripts.sqlite> npx playwright test e2e/perf/stream-perf.spec.ts
 *
 * A stand-in `claude` replays REAL Claude Code session logs (~/.claude/projects/*.jsonl, read only, or
 * REPLAY_SOURCES=<dir of .jsonl>) as the stream-json the app reads: partial-message deltas at about
 * the speed a model writes (text, thinking and tool input), each content block, and each tool result
 * after the real gap (clipped to 0.3–6 s). It never ends its turn, so every agent keeps streaming.
 *
 * Phases: the Conductor on screen with nothing streaming, then STREAM_AGENTS (default 15) agents
 * streaming. For each: main-process CPU (% of one core), renderer CPU, main event-loop lag
 * (p50/p95/p99/max), GC time, IPC messages main sent the window, invoke calls by channel, and a main
 * CPU profile of the streaming phase (STREAM_OUT=<dir> keeps profile + report).
 *
 * Budgets (asserted): streaming main < STREAM_BUDGET_CPU (15) % and lag p95 < STREAM_BUDGET_LAG (50) ms;
 * nothing streaming, window visible, main < STREAM_BUDGET_IDLE (3) %.
 */
const DATA = process.env.COVE_PERF_DATA
const AGENTS = Number(process.env.STREAM_AGENTS || 15)
const PHASE_MS = Number(process.env.STREAM_PHASE_MS || 60_000)
const IDLE_MS = Number(process.env.STREAM_IDLE_MS || 30_000)
const BUDGET_CPU = Number(process.env.STREAM_BUDGET_CPU || 15)
const BUDGET_LAG = Number(process.env.STREAM_BUDGET_LAG || 50)
const BUDGET_IDLE = Number(process.env.STREAM_BUDGET_IDLE || 3)
const OUT = process.env.STREAM_OUT

test('main process under live load: N agents streaming, Conductor on screen', async () => {
  test.skip(process.env.PERF !== '1' || !DATA, 'set PERF=1 and COVE_PERF_DATA')
  test.setTimeout(15 * 60_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-stream-'))
  const data = join(tmp, 'data')
  execFileSync('cp', ['-cR', DATA!, data])
  execFileSync('chmod', ['-R', 'u+w', data]) // a read-only source copy stays read-only
  const replay = join(tmp, 'replay')
  mkdirSync(replay)
  const replays = prepareReplays(replay, AGENTS)
  expect(replays).toBeGreaterThan(0)
  const fake = join(tmp, 'claude')
  writeFileSync(fake, FAKE)
  chmodSync(fake, 0o755)
  // A calm Mac for the load gate: the measured app must not hold its own agents back.
  const load = join(tmp, 'load')
  writeFileSync(load, '2 18')
  const app = await electron.launch({
    args: [process.env.PERF_APP_MAIN || join(__dirname, '..', '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: fake,
      COVE_E2E_LOAD: load,
      COVE_NO_GIT_FETCH: '1',
      REPLAY_DIR: replay,
      NODE_ENV: 'production'
    }
  })
  const report: Record<string, unknown> = { agents: AGENTS, replays }
  if (OUT) mkdirSync(OUT, { recursive: true })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate((theme) => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      if (theme) localStorage.setItem('cove.theme', theme)
    }, process.env.STREAM_THEME ?? '')
    await ev(app, ({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => !x.isAlwaysOnTop())!
      w.setSize(1440, 900)
      w.webContents.setBackgroundThrottling(false)
    })
    await page.reload()
    // Attached, not visible: a copied store may have the sidebar folded.
    await page.waitForSelector('.sidebar', { state: 'attached', timeout: 60_000 })

    // The project with the most agents, and AGENTS of them that are not closed.
    const over = await page.evaluate(() => window.cove.conductorOverview())
    const top = [...over].sort((a, b) => b.total - a.total)[0]
    expect(top, 'a project with a Conductor in the copied store').toBeTruthy()
    const picked = await page.evaluate(
      async ({ name, n }) => {
        const tree = await window.cove.storeTree()
        const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!
        const st = (await window.cove.conductorGet(w.id))!
        const live = st.sessions.filter((s) => s.status !== 'closed')
        return { ws: w.id, ids: live.slice(0, n).map((s) => s.chatId), total: st.sessions.length }
      },
      { name: top.name, n: AGENTS }
    )
    report.project = `${top.name} (${picked.total} agents, ${picked.ids.length} streaming)`
    console.log('STREAMPERF ids', JSON.stringify({ opened: picked.ids[0], ws: picked.ws }))
    await page.getByTestId('sidebar-conductor-row').filter({ hasText: top.name }).first().locator('.sidebar-conductor-name').click()
    await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, {
      timeout: 30_000
    })

    // Meters in main: event-loop lag, GC, what main sends the window, and invoke calls by channel.
    await ev(app, ({ ipcMain, BrowserWindow }) => {
      const g = globalThis as unknown as Record<string, unknown>
      const req = (process as unknown as { getBuiltinModule: (m: string) => unknown })
        .getBuiltinModule
      const { monitorEventLoopDelay, PerformanceObserver } = req(
        'perf_hooks'
      ) as typeof import('perf_hooks')
      const h = monitorEventLoopDelay({ resolution: 10 })
      h.enable()
      const m = {
        h,
        gcMs: 0,
        sends: {} as Record<string, number>,
        invokes: {} as Record<string, number>
      }
      new PerformanceObserver((list: { getEntries: () => { duration: number }[] }) => {
        for (const e of list.getEntries()) m.gcMs += e.duration
      }).observe({ entryTypes: ['gc'] })
      const w = BrowserWindow.getAllWindows().find((x) => !x.isAlwaysOnTop())!
      const wc = w.webContents as unknown as { send: (...a: unknown[]) => void }
      const send = wc.send.bind(wc)
      wc.send = (ch: unknown, ...rest: unknown[]) => {
        const k = String(ch).replace(/:[0-9a-f-]{8,}$/i, ':<id>')
        m.sends[k] = (m.sends[k] ?? 0) + 1
        const cid = (rest[0] as { chatId?: string } | undefined)?.chatId
        if (k === 'chat:appended' && typeof cid === 'string') {
          const kk = `${k}#${cid.slice(0, 8)}`
          m.sends[kk] = (m.sends[kk] ?? 0) + 1
        }
        send(ch, ...rest)
      }
      const handlers = (
        ipcMain as unknown as { _invokeHandlers?: Map<string, (...a: unknown[]) => unknown> }
      )._invokeHandlers
      if (handlers)
        for (const [ch, fn] of handlers) {
          handlers.set(ch, (...a: unknown[]) => {
            m.invokes[ch] = (m.invokes[ch] ?? 0) + 1
            // Which chats re-read or save their whole transcript.
            if ((ch === 'chat:load-snapshot' || ch === 'chat:save-patch') && typeof a[1] === 'string') {
              const k = `${ch}#${(a[1] as string).slice(0, 8)}`
              m.invokes[k] = (m.invokes[k] ?? 0) + 1
            }
            return fn(...a)
          })
        }
      g.__perf = m
    })
    const sample = async (): Promise<{ main: number; renderer: number; gpu: number }> =>
      ev(app, ({ app: a }) => {
        const r = { main: 0, renderer: 0, gpu: 0 }
        for (const p of a.getAppMetrics()) {
          const c = (p.cpu as unknown as { cumulativeCPUUsage?: number }).cumulativeCPUUsage ?? 0
          if (p.type === 'Browser') r.main += c
          else if (p.type === 'Tab') r.renderer += c
          else if (p.type === 'GPU') r.gpu += c
        }
        return r
      })
    const phase = async (
      name: string,
      ms: number,
      profile?: string
    ): Promise<Record<string, number | string>> => {
      await ev(app, () => {
        const m = (
          globalThis as unknown as {
            __perf: { h: { reset: () => void }; gcMs: number; sends: object; invokes: object }
          }
        ).__perf
        m.h.reset()
        m.gcMs = 0
        m.sends = {}
        m.invokes = {}
      })
      const a = await sample()
      if (profile)
        await ev(app, () => {
          const req = (process as unknown as { getBuiltinModule: (m: string) => unknown })
            .getBuiltinModule
          const { Session } = req('inspector') as typeof import('inspector')
          const s = new Session()
          s.connect()
          ;(globalThis as unknown as Record<string, unknown>).__prof = s
          s.post('Profiler.enable')
          s.post('Profiler.setSamplingInterval', { interval: 1000 })
          s.post('Profiler.start')
        })
      // The renderer too: its JS profile, and a timeline trace of the native work JS profiles show
      // as "(program)" (style, layout, paint, animations), summed by event name.
      const cdp = profile ? await page.context().newCDPSession(page) : null
      const trace: { name: string; dur?: number; ph: string }[] = []
      if (cdp) {
        await cdp.send('Profiler.enable')
        await cdp.send('Profiler.setSamplingInterval', { interval: 1000 })
        await cdp.send('Profiler.start')
        cdp.on('Tracing.dataCollected', (e: { value: { name: string; dur?: number; ph: string }[] }) => {
          for (const x of e.value) if (x.ph === 'X' && x.dur) trace.push(x)
        })
        await cdp.send('Tracing.start', {
          categories: 'devtools.timeline,disabled-by-default-devtools.timeline,blink,cc,viz',
          options: 'record-continuously'
        } as never)
      }
      await page.waitForTimeout(ms)
      const b = await sample()
      let traceTop = ''
      let animations = 0
      let animNames = ''
      if (cdp) {
        const r = (await cdp.send('Profiler.stop')) as { profile: unknown }
        writeFileSync(profile!.replace('main-', 'renderer-'), JSON.stringify(r.profile))
        const done = new Promise<void>((res) => cdp.once('Tracing.tracingComplete', () => res()))
        await cdp.send('Tracing.end')
        await done
        const by: Record<string, number> = {}
        for (const x of trace) by[x.name] = (by[x.name] ?? 0) + x.dur! / 1000
        traceTop = Object.entries(by)
          .sort((x, y) => y[1] - x[1])
          .slice(0, 25)
          .map(([k, v]) => `${k}=${Math.round(v / (ms / 1000))}ms/s`)
          .join(' ')
        ;[animations, animNames] = await page.evaluate(() => {
          const run = document.getAnimations().filter((x) => x.playState === 'running')
          const n: Record<string, number> = {}
          for (const a of run) {
            const t = (a.effect as KeyframeEffect | null)?.target as Element | null
            const k = `${(a as CSSAnimation).animationName ?? 'js'}@${t?.className?.toString().split(' ')[0] ?? '?'}`
            n[k] = (n[k] ?? 0) + 1
          }
          return [run.length, Object.entries(n).map(([k, v]) => `${k}×${v}`).join(' ')] as const
        })
        await cdp.detach()
      }
      if (profile) {
        const prof = await ev(
          app,
          () =>
            new Promise<string>((res) => {
              const s = (
                globalThis as unknown as {
                  __prof: {
                    post: (m: string, cb: (e: unknown, r: { profile: unknown }) => void) => void
                    disconnect: () => void
                  }
                }
              ).__prof
              s.post('Profiler.stop', (_e, r) => {
                s.disconnect()
                res(JSON.stringify(r.profile))
              })
            })
        )
        writeFileSync(profile, prof)
      }
      const m = await ev(app, () => {
        const p = (
          globalThis as unknown as {
            __perf: {
              h: { percentile: (n: number) => number; max: number }
              gcMs: number
              sends: Record<string, number>
              invokes: Record<string, number>
            }
          }
        ).__perf
        return {
          p50: p.h.percentile(50) / 1e6,
          p95: p.h.percentile(95) / 1e6,
          p99: p.h.percentile(99) / 1e6,
          max: p.h.max / 1e6,
          gcMs: p.gcMs,
          sends: p.sends,
          invokes: p.invokes
        }
      })
      const sec = ms / 1000
      const pct = (x: number): number => Math.round((x / sec) * 1000) / 10
      const top = (o: Record<string, number>): string =>
        Object.entries(o)
          .sort((x, y) => y[1] - x[1])
          .slice(0, 14)
          .map(([k, v]) => `${k}=${Math.round((v / sec) * 10) / 10}/s`)
          .join(' ')
      const row = {
        phase: name,
        seconds: sec,
        mainCpu: pct(b.main - a.main),
        rendererCpu: pct(b.renderer - a.renderer),
        gpuCpu: pct(b.gpu - a.gpu),
        lagP50: Math.round(m.p50 * 10) / 10,
        lagP95: Math.round(m.p95 * 10) / 10,
        lagP99: Math.round(m.p99 * 10) / 10,
        lagMax: Math.round(m.max),
        gcPct: Math.round((m.gcMs / ms) * 1000) / 10,
        sendsPerSec:
          Math.round((Object.values(m.sends).reduce((x, y) => x + y, 0) / sec) * 10) / 10,
        thumbnailsPerSec: Math.round(((m.invokes['files:thumbnail'] ?? 0) / sec) * 10) / 10,
        animations,
        animNames,
        traceTop,
        topSends: top(m.sends),
        topInvokes: top(m.invokes)
      }
      console.log('STREAMPERF', JSON.stringify(row))
      return row
    }

    await page.waitForTimeout(Number(process.env.STREAM_SETTLE_MS || 10_000))
    // An A/B experiment: extra css for the whole run (STREAM_CSS='.x { animation: none !important }').
    if (process.env.STREAM_CSS)
      await page.addStyleTag({ content: process.env.STREAM_CSS })
    // STREAM_IDLE_PROFILE=1 keeps a main and a renderer profile of the idle phase too.
    const idle = await phase(
      'Conductor on screen, nothing streaming',
      IDLE_MS,
      OUT && process.env.STREAM_IDLE_PROFILE === '1' ? join(OUT, 'main-idle.cpuprofile') : undefined
    )
    // The person watches one of them: its card opened, its real chat docked beside Main, and its
    // message sent from there, so the window owns that agent and draws every delta (as when someone
    // opens a running agent: the chat adopts it).
    const watch = process.env.STREAM_OPEN !== '0'
    if (watch) {
      const card = page.locator(
        `[data-testid=conductor-panel]:visible .cr[data-chat="${picked.ids[0]}"] .cr-open`
      )
      // On its left edge: the hover actions sit over the middle of a narrow card.
      await card.first().click({ timeout: 20_000, position: { x: 24, y: 12 } })
      const box = page.getByTestId('agent-docked-chat').locator('textarea').first()
      await box.click({ timeout: 20_000 }).catch(async (e) => {
        if (OUT) await page.screenshot({ path: join(OUT, 'open-failed.png') })
        console.log(
          'STREAMPERF open-failed',
          await page.evaluate(() =>
            JSON.stringify(
              [...document.querySelectorAll('[data-testid=agent-docked-chat], .workspace-view')].map((e) => ({
                cls: e.className,
                desk: (e as HTMLElement).dataset.desk,
                r: e.getBoundingClientRect().toJSON(),
                ta: e.querySelectorAll('textarea').length,
                html: e.innerHTML.length
              }))
            )
          )
        )
        throw e
      })
      await box.fill('Keep going.')
      await box.press('Enter')
      if (OUT && process.env.STREAM_SHOT_OPEN) {
        await page.waitForTimeout(4000)
        await page.screenshot({ path: join(OUT, process.env.STREAM_SHOT_OPEN) })
      }
    }
    for (const id of watch ? picked.ids.slice(1) : picked.ids)
      await page.evaluate((c) => void window.cove.conductorSend(c, 'Keep going.'), id)
    await page.waitForTimeout(Number(process.env.STREAM_WARM_MS || 15_000))
    // A busy Mac starts 17 processes slowly: wait for them (up to a minute) rather than fail.
    const readLog = (): string =>
      existsSync(join(replay, 'log')) ? readFileSync(join(replay, 'log'), 'utf8') : ''
    // An agent whose folder was removed on disk since the store was copied cannot start: allow a few.
    const want = Math.ceil(Math.min(AGENTS, picked.ids.length) * 0.8)
    await expect
      .poll(() => (readLog().match(/ started$/gm) ?? []).length, { timeout: 60_000 })
      .toBeGreaterThanOrEqual(want)
    const log = readLog()
    console.log(
      'STREAMPERF stand-ins\n' +
        log
          .split('\n')
          .map((l) => l.slice(0, 200))
          .join('\n')
    )
    report.streaming = (log.match(/ started$/gm) ?? []).length
    const live = await phase(
      `${report.streaming} agents streaming, Conductor on screen`,
      PHASE_MS,
      OUT ? join(OUT, 'main-streaming.cpuprofile') : join(tmp, 'main-streaming.cpuprofile')
    )
    // A burst of project changes (agents cutting copies, turns ending): the window reads every
    // project's worktrees again on each. Reported, not asserted.
    await ev(app, ({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => !x.isAlwaysOnTop())!
      ;(globalThis as unknown as Record<string, unknown>).__burst = setInterval(
        () => w.webContents.send('projects:changed', {}),
        250
      )
    })
    const burst = await phase(
      'projects:changed 4×/s while streaming',
      Number(process.env.STREAM_BURST_MS || 20_000)
    )
    await ev(app, () =>
      clearInterval((globalThis as unknown as { __burst: NodeJS.Timeout }).__burst)
    )
    report.phases = [idle, live, burst]
    if (OUT) {
      writeFileSync(join(OUT, 'stream-perf.json'), JSON.stringify(report, null, 2))
      if (process.env.STREAM_SHOT)
        await page.screenshot({ path: join(OUT, process.env.STREAM_SHOT) })
    }
    console.log('STREAMPERF report', JSON.stringify(report))
    if (process.env.STREAM_ASSERT !== '0') {
      expect(idle.mainCpu, 'main CPU, window visible, nothing streaming').toBeLessThan(BUDGET_IDLE)
      expect(live.mainCpu, `main CPU, ${picked.ids.length} agents streaming`).toBeLessThan(
        BUDGET_CPU
      )
      expect(live.lagP95, 'main event-loop lag p95 (ms) while streaming').toBeLessThan(BUDGET_LAG)
      // A streamed token must not re-make the pictures already on screen (Markdown's renderers).
      expect(live.thumbnailsPerSec, 'pictures re-made per second while streaming').toBeLessThan(0.5)
    }
  } finally {
    await app.close().catch(() => undefined)
    if (existsSync(tmp)) rmSync(tmp, { recursive: true, force: true })
  }
})
