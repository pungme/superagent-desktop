import { test, expect, _electron as electron, type Page, type CDPSession } from '@playwright/test'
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
import { execFileSync } from 'child_process'
import { FAKE, prepareReplays, ev } from './_replay'

/**
 * The main window's renderer over a long run (2026-12-21, "superagent sometimes get incredibly
 * slow": the window at ~90 % of a core and 1.9 GB after 3 h, 20 agents, the Mac idle).
 *
 *   PERF=1 COVE_PERF_DATA=<copies of cove.db + transcripts.sqlite> npx playwright test e2e/perf/renderer-cpu-perf.spec.ts
 *
 * N agents (STREAM_AGENTS, 17) stream real sessions in the biggest project, its Conductor on
 * screen. Phases, each RCPU_WINDOW_S (30) seconds of ps CPU on the window's process: idle before
 * any agent streams, streaming with the list on screen, streaming with one agent opened. Then
 * RCPU_MINUTES (20) of streaming with a sample every 2 min (CPU, heap after GC, DOM nodes,
 * listeners), and the phases again at the end: whatever grows with time shows as end − start.
 * Each phase keeps a JS CPU profile and a 5 s devtools trace summed by event (style, layout,
 * paint, script) so "(program)" in a profile can be named. RCPU_OUT=<dir> keeps report.json and
 * the raw profiles.
 */
const DATA = process.env.COVE_PERF_DATA
const AGENTS = Number(process.env.STREAM_AGENTS || 17)
const MINUTES = Number(process.env.RCPU_MINUTES || 20)
const WINDOW_S = Number(process.env.RCPU_WINDOW_S || 30)
const OUT = process.env.RCPU_OUT
/** Really on screen, so the window paints: a quiet run's window is never shown and skips style,
 *  layout and paint for frames nobody sees. Nearly transparent, click-through and on top (an
 *  occluded window stops painting too), so it does not get in the way of whoever uses the Mac. */
const VISIBLE = process.env.RCPU_VISIBLE === '1'

type Profile = {
  nodes: {
    id: number
    callFrame: { functionName: string; url: string; lineNumber: number }
    children?: number[]
  }[]
  samples: number[]
  timeDeltas: number[]
}

function profileTop(p: Profile, n = 25): { self: string[]; incl: string[] } {
  const byId = new Map(p.nodes.map((x) => [x.id, x]))
  const parent = new Map<number, number>()
  for (const x of p.nodes) for (const c of x.children ?? []) parent.set(c, x.id)
  const key = (id: number): string => {
    const cf = byId.get(id)!.callFrame
    return `${cf.functionName || '(anon)'} ${cf.url.split('/').pop()}:${cf.lineNumber}`
  }
  const self = new Map<string, number>()
  const incl = new Map<string, number>()
  let total = 0
  p.samples.forEach((s, i) => {
    const dt = p.timeDeltas[i] ?? 0
    total += dt
    self.set(key(s), (self.get(key(s)) ?? 0) + dt)
    const seen = new Set<string>()
    for (let x: number | undefined = s; x !== undefined; x = parent.get(x)) {
      const k = key(x)
      if (seen.has(k)) continue
      seen.add(k)
      incl.set(k, (incl.get(k) ?? 0) + dt)
    }
  })
  const fmt = (m: Map<string, number>): string[] =>
    [...m.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, n)
      .map(([k, v]) => `${((v / total) * 100).toFixed(1)}% ${k}`)
  return { self: fmt(self), incl: fmt(incl) }
}

async function cpuProfile(cdp: CDPSession, ms: number): Promise<Profile> {
  await cdp.send('Profiler.enable')
  await cdp.send('Profiler.setSamplingInterval', { interval: 500 })
  await cdp.send('Profiler.start')
  await new Promise((r) => setTimeout(r, ms))
  const { profile } = (await cdp.send('Profiler.stop')) as { profile: Profile }
  return profile
}

/** A devtools trace of the window, summed by top-level event: where "(program)" goes. */
async function traceSummary(
  cdp: CDPSession,
  ms: number
): Promise<{ byName: Record<string, number>; frames: number; raw: unknown[] }> {
  const events: {
    name: string
    ph: string
    dur?: number
    tid: number
    pid: number
    cat: string
  }[] = []
  const on = (e: { value: typeof events }): void => void events.push(...e.value)
  cdp.on('Tracing.dataCollected', on as never)
  await cdp.send('Tracing.start', {
    traceConfig: {
      includedCategories: [
        'devtools.timeline',
        'disabled-by-default-devtools.timeline',
        'blink',
        'cc',
        'v8'
      ],
      excludedCategories: ['*']
    },
    transferMode: 'ReportEvents'
  } as never)
  await new Promise((r) => setTimeout(r, ms))
  const done = new Promise<void>((r) => cdp.once('Tracing.tracingComplete', () => r()))
  await cdp.send('Tracing.end')
  await done
  cdp.off('Tracing.dataCollected', on as never)
  // The renderer main thread: the one with the most RunTask/FunctionCall time.
  const mainTid = (() => {
    const t = events.find(
      (e) =>
        e.name === 'thread_name' &&
        (e as never as { args: { name: string } }).args?.name === 'CrRendererMain'
    )
    return t?.tid
  })()
  const byName: Record<string, number> = {}
  let frames = 0
  for (const e of events) {
    if (e.tid !== mainTid) continue
    if (e.name === 'BeginMainThreadFrame' || e.name === 'BeginFrame') frames++
    if (e.ph !== 'X' || !e.dur) continue
    if (
      ![
        'RunTask',
        'FunctionCall',
        'EvaluateScript',
        'TimerFire',
        'FireAnimationFrame',
        'EventDispatch',
        'UpdateLayoutTree',
        'Layout',
        'Paint',
        'PrePaint',
        'Layerize',
        'UpdateLayer',
        'ParseHTML',
        'MinorGC',
        'MajorGC',
        'V8.GC_SCAVENGER',
        'ProfileCall',
        'v8.callFunction',
        'HitTest',
        'ScheduleStyleRecalculation',
        'CommitLoad',
        'Commit',
        'UpdateLayerTree',
        'IntersectionObserverController::computeIntersections',
        'ResizeObserverController::DeliverObservations',
        'Animation',
        'Document::updateStyleAndLayoutTree',
        'LocalFrameView::RunPostLifecycleSteps'
      ].includes(e.name)
    )
      continue
    byName[e.name] = (byName[e.name] ?? 0) + e.dur / 1000
  }
  for (const k of Object.keys(byName)) byName[k] = Math.round(byName[k])
  return { byName, frames, raw: events }
}

function cpuOf(pid: number): number {
  try {
    return Number(
      execFileSync('/bin/ps', ['-o', 'pcpu=', '-p', String(pid)])
        .toString()
        .trim()
    )
  } catch {
    return -1
  }
}

/** Average CPU of the window's process over `s` seconds, sampled each second (ps's decayed %CPU is too slow). */
function cpuSeconds(pid: number): number {
  try {
    return (
      Number(
        execFileSync('/bin/ps', ['-o', 'time=', '-p', String(pid)])
          .toString()
          .trim()
          .split(':')
          .reduce((acc, x) => acc * 60 + Number(x), 0)
      ) || 0
    )
  } catch {
    return -1
  }
}

test('window renderer CPU and memory: agents streaming for a long run', async () => {
  test.skip(process.env.PERF !== '1' || !DATA, 'set PERF=1 and COVE_PERF_DATA')
  test.setTimeout((MINUTES + 20) * 60_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-rcpu-'))
  const data = join(tmp, 'data')
  mkdirSync(data)
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  execFileSync('chmod', ['-R', 'u+w', data])
  const replay = join(tmp, 'replay')
  mkdirSync(replay)
  expect(prepareReplays(replay, AGENTS)).toBeGreaterThan(0)
  const fake = join(tmp, 'claude')
  writeFileSync(fake, FAKE)
  chmodSync(fake, 0o755)
  const load = join(tmp, 'load')
  writeFileSync(load, '2 18')
  const app = await electron.launch({
    args: [
      process.env.PERF_APP_MAIN || join(__dirname, '..', '..', 'out', 'main', 'index.js'),
      '--use-mock-keychain',
      '--password-store=basic'
    ],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: fake,
      COVE_E2E_LOAD: load,
      COVE_NO_GIT_FETCH: '1',
      REPLAY_DIR: replay,
      NODE_ENV: 'production',
      ...(VISIBLE ? { COVE_E2E_TRUE_SIGHT: '1' } : {})
    }
  })
  const report: Record<string, unknown> = { agents: AGENTS, minutes: MINUTES }
  if (OUT) mkdirSync(OUT, { recursive: true })
  try {
    const page: Page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    const winId = await ev(
      app,
      ({ BrowserWindow, BaseWindow }, visible) => {
        const w = BrowserWindow.getAllWindows().find((x) => !x.isAlwaysOnTop())!
        w.setSize(1440, 900)
        w.webContents.setBackgroundThrottling(false)
        if (visible) {
          w.setOpacity(0.02)
          w.setIgnoreMouseEvents(true)
          w.setAlwaysOnTop(true, 'floating')
          // quiet.ts turns BrowserWindow's show off; the base class's still works.
          BaseWindow.prototype.showInactive.call(w)
        }
        return w.id
      },
      VISIBLE
    )
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const pid = await ev(
      app,
      ({ BrowserWindow }, id) => BrowserWindow.fromId(id)!.webContents.getOSProcessId(),
      winId
    )
    report.visible = await ev(
      app,
      ({ BrowserWindow }, id) => BrowserWindow.fromId(id)!.isVisible(),
      winId
    )
    const over = await page.evaluate(() => window.cove.conductorOverview())
    const topProject = [...over].sort((a, b) => b.total - a.total)[0]
    const picked = await page.evaluate(
      async ({ name, n }) => {
        const tree = await window.cove.storeTree()
        const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!
        const st = (await window.cove.conductorGet(w.id))!
        const live = st.sessions.filter((s) => s.status !== 'closed')
        return { ws: w.id, ids: live.slice(0, n).map((s) => s.chatId), total: st.sessions.length }
      },
      { name: topProject.name, n: AGENTS }
    )
    report.project = `${topProject.name} (${picked.total} agents)`
    await page
      .getByTestId('sidebar-conductor-row')
      .filter({ hasText: topProject.name })
      .first()
      .locator('.sidebar-conductor-name')
      .click()
    await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, {
      timeout: 30_000
    })
    const cdp = await page.context().newCDPSession(page)

    const sample = async (label: string): Promise<Record<string, number | string>> => {
      await cdp.send('HeapProfiler.collectGarbage')
      const heap = (await cdp.send('Runtime.getHeapUsage')) as { usedSize: number }
      const dom = (await cdp.send('Memory.getDOMCounters').catch(() => null)) as {
        nodes: number
        jsEventListeners: number
      } | null
      const rss = await ev(
        app,
        ({ app: a }, p) => a.getAppMetrics().find((m) => m.pid === p)?.memory.workingSetSize ?? 0,
        pid
      )
      const c0 = cpuSeconds(pid)
      const t0 = Date.now()
      await page.waitForTimeout(WINDOW_S * 1000)
      const cpu = ((cpuSeconds(pid) - c0) / ((Date.now() - t0) / 1000)) * 100
      const row = {
        label,
        cpu: Math.round(cpu),
        psNow: cpuOf(pid),
        heapMB: Math.round(heap.usedSize / 1048576),
        rssMB: Math.round(rss / 1024),
        domNodes: dom?.nodes ?? -1,
        listeners: dom?.jsEventListeners ?? -1
      }
      console.log('RCPU', JSON.stringify(row))
      return row
    }
    const look = async (label: string): Promise<Record<string, unknown>> => {
      const row: Record<string, unknown> = await sample(label)
      const prof = await cpuProfile(cdp, 8000)
      const top = profileTop(prof)
      row.profile = top
      const tr = await traceSummary(cdp, 5000)
      row.trace = tr.byName
      row.frames = tr.frames
      console.log('RCPU trace', label, tr.frames, JSON.stringify(tr.byName))
      console.log('RCPU self', label, JSON.stringify(top.self.slice(0, 15)))
      console.log('RCPU incl', label, JSON.stringify(top.incl.slice(0, 30)))
      if (OUT) {
        const safe = label.replace(/[^a-z0-9]+/gi, '-')
        writeFileSync(join(OUT, `${safe}.cpuprofile`), JSON.stringify(prof))
        writeFileSync(join(OUT, `${safe}.trace.json`), JSON.stringify(tr.raw))
      }
      return row
    }

    const phases: Record<string, unknown>[] = []
    await page.waitForTimeout(10_000)
    phases.push(await look('idle, list on screen'))

    for (const id of picked.ids)
      await page.evaluate((c) => void window.cove.conductorSend(c, 'Keep going.'), id)
    const readLog = (): string =>
      existsSync(join(replay, 'log')) ? readFileSync(join(replay, 'log'), 'utf8') : ''
    await expect
      .poll(() => (readLog().match(/ started$/gm) ?? []).length, { timeout: 90_000 })
      .toBeGreaterThanOrEqual(Math.ceil(picked.ids.length * 0.8))
    report.streaming = (readLog().match(/ started$/gm) ?? []).length
    await page.waitForTimeout(10_000)
    phases.push(await look('streaming, list (start)'))

    const openAgent = async (id: string): Promise<void> => {
      await page
        .locator(`[data-testid=conductor-panel]:visible .cr[data-chat="${id}"] .cr-open`)
        .first()
        .click({ timeout: 5_000, position: { x: 24, y: 12 } })
        .catch(() => {})
      await page.waitForTimeout(3000)
    }
    await openAgent(picked.ids[0])
    phases.push(await look('streaming, agent opened (start)'))
    await page.keyboard.press('Escape').catch(() => {})

    // The long run: the person opens an agent now and then, the list otherwise.
    const started = Date.now()
    let k = 0
    let next = started + 120_000
    const samples: Record<string, unknown>[] = []
    while (Date.now() - started < MINUTES * 60_000) {
      if (k % 3 === 0) await openAgent(picked.ids[k % picked.ids.length])
      else await page.keyboard.press('Escape').catch(() => {})
      k++
      await page.waitForTimeout(20_000)
      if (Date.now() >= next) {
        await page.keyboard.press('Escape').catch(() => {})
        samples.push(await sample(`${Math.round((Date.now() - started) / 60_000)} min, list`))
        next += 120_000
      }
    }
    await page.keyboard.press('Escape').catch(() => {})
    await page.waitForTimeout(3000)
    phases.push(await look('streaming, list (end)'))
    await openAgent(picked.ids[0])
    phases.push(await look('streaming, agent opened (end)'))
    report.phases = phases
    report.samples = samples
    if (OUT) {
      writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 1))
      await page.screenshot({ path: join(OUT, 'end.png') })
    }
    await cdp.detach()
  } finally {
    await app.close().catch(() => undefined)
    if (existsSync(tmp)) rmSync(tmp, { recursive: true, force: true })
  }
})

/**
 * The live window's hot frames (2026-12-21, a symbolicated `sample` of the 95 % renderer) were
 * Blink's scroll-driven animation timelines: LocalFrame::UpdateScrollSnapshotClients and
 * ScrollSnapshotTimeline::UpdateSnapshotInternal every frame, for every view()/scroll() timeline
 * in the page. This switches them off and on in one window and compares the window's CPU.
 *
 *   PERF=1 RCPU_AB=1 COVE_PERF_DATA=… [RCPU_VISIBLE=1] npx playwright test e2e/perf/renderer-cpu-perf.spec.ts -g timelines
 */
test('scroll-driven timelines: window CPU with and without them', async () => {
  test.skip(
    process.env.PERF !== '1' || process.env.RCPU_AB !== '1' || !DATA,
    'set PERF=1 RCPU_AB=1 and COVE_PERF_DATA'
  )
  test.setTimeout(20 * 60_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-rcpu-ab-'))
  const data = join(tmp, 'data')
  mkdirSync(data)
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  execFileSync('chmod', ['-R', 'u+w', data])
  const replay = join(tmp, 'replay')
  mkdirSync(replay)
  expect(prepareReplays(replay, AGENTS)).toBeGreaterThan(0)
  const fake = join(tmp, 'claude')
  writeFileSync(fake, FAKE)
  chmodSync(fake, 0o755)
  const load = join(tmp, 'load')
  writeFileSync(load, '2 18')
  const app = await electron.launch({
    args: [
      process.env.PERF_APP_MAIN || join(__dirname, '..', '..', 'out', 'main', 'index.js'),
      '--use-mock-keychain',
      '--password-store=basic'
    ],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: fake,
      COVE_E2E_LOAD: load,
      COVE_NO_GIT_FETCH: '1',
      REPLAY_DIR: replay,
      NODE_ENV: 'production',
      ...(VISIBLE ? { COVE_E2E_TRUE_SIGHT: '1' } : {})
    }
  })
  const out: Record<string, unknown> = {}
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    const winId = await ev(
      app,
      ({ BrowserWindow, BaseWindow }, visible) => {
        const w = BrowserWindow.getAllWindows().find((x) => !x.isAlwaysOnTop())!
        w.setSize(1440, 900)
        w.webContents.setBackgroundThrottling(false)
        if (visible) {
          w.setOpacity(0.02)
          w.setIgnoreMouseEvents(true)
          w.setAlwaysOnTop(true, 'floating')
          BaseWindow.prototype.showInactive.call(w)
        }
        return w.id
      },
      VISIBLE
    )
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const pid = await ev(
      app,
      ({ BrowserWindow }, id) => BrowserWindow.fromId(id)!.webContents.getOSProcessId(),
      winId
    )
    // A window in front, as the person has it: an unfocused one pauses its loops (lib/sight.ts).
    const focusNow = (): Promise<void> =>
      ev(
        app,
        ({ BrowserWindow }, id) => BrowserWindow.fromId(id)!.webContents.send('app:focus', true),
        winId
      )
    await focusNow()
    const over = await page.evaluate(() => window.cove.conductorOverview())
    const topProject = [...over].sort((a, b) => b.total - a.total)[0]
    // The person has been in every project today (each Conductor stays mounted a while).
    const rows = page.getByTestId('sidebar-conductor-row')
    for (let i = 0; i < (await rows.count()); i++) {
      await rows
        .nth(i)
        .locator('.sidebar-conductor-name')
        .click()
        .catch(() => {})
      await page.waitForTimeout(2000)
    }
    await rows
      .filter({ hasText: topProject.name })
      .first()
      .locator('.sidebar-conductor-name')
      .click()
    await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, {
      timeout: 30_000
    })
    const ids = await page.evaluate(
      async ({ name, n }) => {
        const tree = await window.cove.storeTree()
        const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!
        const st = (await window.cove.conductorGet(w.id))!
        return st.sessions
          .filter((s) => s.status !== 'closed')
          .slice(0, n)
          .map((s) => s.chatId)
      },
      { name: topProject.name, n: AGENTS }
    )
    for (const id of ids)
      await page.evaluate((c) => void window.cove.conductorSend(c, 'Keep going.'), id)
    await page.waitForTimeout(20_000)

    const timelines = (): Promise<Record<string, number | string>> =>
      page.evaluate(() => {
        let scroll = 0
        let view = 0
        const all = document.getAnimations()
        for (const a of all) {
          const t = a.timeline as AnimationTimeline | null
          const name = t?.constructor?.name
          if (name === 'ViewTimeline') view++
          else if (name === 'ScrollTimeline') scroll++
        }
        const cards = document.querySelectorAll('.cd-tree.cards .cr').length
        const lists = document.querySelectorAll('.cd-list:is(.cards, .compact)').length
        const names = [
          ...new Set(all.map((a) => (a.timeline as AnimationTimeline | null)?.constructor?.name))
        ]
        return { scroll, view, all: all.length, cards, lists, names: names.join(',') }
      })
    const fps = (): Promise<number> =>
      page.evaluate(
        () =>
          new Promise<number>((res) => {
            let n = 0
            const t0 = performance.now()
            const tick = (): void => {
              n++
              if (performance.now() - t0 < 3000) requestAnimationFrame(tick)
              else res(Math.round(n / 3))
            }
            requestAnimationFrame(tick)
          })
      )
    const measure = async (label: string): Promise<Record<string, unknown>> => {
      const c0 = cpuSeconds(pid)
      const t0 = Date.now()
      await page.waitForTimeout(WINDOW_S * 1000)
      const cpu = Math.round(((cpuSeconds(pid) - c0) / ((Date.now() - t0) / 1000)) * 100)
      const row = { label, cpu, fps: await fps(), timelines: await timelines() }
      console.log('RCPU-AB', JSON.stringify(row))
      return row
    }
    const off = async (on: boolean): Promise<void> =>
      page.evaluate((on) => {
        let s = document.getElementById('rcpu-ab')
        if (on) {
          s ??= Object.assign(document.createElement('style'), { id: 'rcpu-ab' })
          s.textContent = `.cd-list, .cd-tree .cr::before, .cd-tree .cr-dot { animation-timeline: auto !important; animation: none !important; }`
          document.head.appendChild(s)
        } else s?.remove()
      }, on)
    const rowsAB: Record<string, unknown>[] = []
    // The person's list is scrolled: cards pass under the pinned source, inside the fade's range.
    const scrolled = await page.evaluate(
      (frac) => {
        const lists = [
          ...document.querySelectorAll<HTMLElement>('.cd-list:is(.cards, .compact)')
        ].filter((l) => l.offsetParent !== null && l.scrollHeight > l.clientHeight)
        for (const l of lists) l.scrollTop = (l.scrollHeight - l.clientHeight) * frac
        const dot = lists[0]?.querySelector<HTMLElement>('.cr-dot')
        const before = lists[0]?.querySelector<HTMLElement>('.cr')
        return {
          lists: lists.length,
          top: lists[0]?.scrollTop,
          dotTimeline: dot ? getComputedStyle(dot).animationTimeline : null,
          dotAnims: dot
            ?.getAnimations()
            .map(
              (a) =>
                `${(a as CSSAnimation).animationName}:${a.timeline?.constructor?.name}:${a.playState}`
            ),
          beforeTimeline: before ? getComputedStyle(before, '::before').animationTimeline : null,
          subtreeAnims: lists[0]?.getAnimations({ subtree: true }).length
        }
      },
      Number(process.env.RCPU_SCROLL ?? 0.5)
    )
    console.log('RCPU-AB scrolled', JSON.stringify(scrolled))
    out.scrolled = scrolled
    // The cost per frame, frames forced (a rAF loop) so it does not depend on what animates.
    const forced = async (label: string): Promise<Record<string, unknown>> => {
      const c0 = cpuSeconds(pid)
      const t0 = Date.now()
      const frames = await page.evaluate(
        () =>
          new Promise<number>((res) => {
            let n = 0
            const start = performance.now()
            const tick = (): void => {
              n++
              if (performance.now() - start < 10_000) requestAnimationFrame(tick)
              else res(n)
            }
            requestAnimationFrame(tick)
          })
      )
      const secs = (Date.now() - t0) / 1000
      const cpu = Math.round(((cpuSeconds(pid) - c0) / secs) * 100)
      const row = {
        label,
        forcedCpu: cpu,
        fps: Math.round(frames / 10),
        msPerFrame: +((cpu * 10) / frames).toFixed(2)
      }
      console.log('RCPU-AB', JSON.stringify(row))
      return row
    }
    // Cards restyled the way streaming restyles them (state classes come and go), each change
    // painted: if every restyle leaves a timeline behind, the per-frame cost climbs.
    const restyle = (times: number): Promise<void> =>
      page.evaluate(async (times) => {
        const frame = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => r()))
        for (let k = 0; k < times; k++) {
          for (const el of document.querySelectorAll(
            '.cd-tree.cards .cr, .cd-tree.cards .cr-dot, .cd-list'
          ))
            el.classList.toggle('rcpu-x')
          await frame()
        }
      }, times)
    const RESTYLES = Number(process.env.RCPU_RESTYLES || 300)
    rowsAB.push(await forced('F0 forced frames, fresh'))
    await restyle(RESTYLES)
    rowsAB.push(await forced(`F1 forced frames, after ${RESTYLES} restyles`))
    await restyle(RESTYLES)
    rowsAB.push(await forced(`F2 forced frames, after ${2 * RESTYLES} restyles`))
    await off(true)
    rowsAB.push(await forced('F3 forced frames, timelines off'))
    await off(false)
    rowsAB.push(await measure('A timelines on'))
    await off(true)
    rowsAB.push(await measure('B timelines off'))
    await off(false)
    rowsAB.push(await measure('A2 timelines on again'))
    // Hours of use in minutes: projects switched, agents opened and closed, cards mounted and gone.
    const churn = Number(process.env.RCPU_CHURN || 40)
    const n = await rows.count()
    for (let i = 0; i < churn; i++) {
      await rows
        .nth(i % n)
        .locator('.sidebar-conductor-name')
        .click()
        .catch(() => {})
      await page.waitForTimeout(700)
      await page
        .locator('[data-testid=conductor-panel]:visible .cr .cr-open')
        .nth(i % 5)
        .click({ timeout: 2000, position: { x: 24, y: 12 } })
        .catch(() => {})
      await page.waitForTimeout(700)
      await page.keyboard.press('Escape').catch(() => {})
    }
    await rows
      .filter({ hasText: topProject.name })
      .first()
      .locator('.sidebar-conductor-name')
      .click()
    await page.waitForTimeout(5000)
    rowsAB.push(await measure(`C after ${churn} switches`))
    rowsAB.push(await forced(`F4 forced frames, after ${churn} switches`))
    if (process.env.RCPU_SNAP) {
      // Detached elements still alive keep their animations' timelines registered with the frame.
      const cdp = await page.context().newCDPSession(page)
      await cdp.send('HeapProfiler.collectGarbage')
      const dom = await cdp.send('Memory.getDOMCounters')
      console.log('RCPU-AB dom', JSON.stringify(dom))
      const chunks: string[] = []
      cdp.on('HeapProfiler.addHeapSnapshotChunk', (e) => void chunks.push(e.chunk))
      await cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false })
      writeFileSync(process.env.RCPU_SNAP, chunks.join(''))
      await cdp.detach()
    }
    await off(true)
    rowsAB.push(await measure(`D after ${churn} switches, timelines off`))
    await off(false)
    out.rows = rowsAB
    out.project = topProject.name
    if (OUT) {
      mkdirSync(OUT, { recursive: true })
      writeFileSync(join(OUT, 'ab.json'), JSON.stringify(out, null, 1))
    }
  } finally {
    await app.close().catch(() => undefined)
    if (existsSync(tmp)) rmSync(tmp, { recursive: true, force: true })
  }
})
