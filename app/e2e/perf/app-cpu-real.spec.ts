import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, writeFileSync, chmodSync, mkdirSync } from 'fs'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'

/**
 * Superagent's own CPU on a CLONE of the real stores, in a VISIBLE window: the Conductor open on a
 * project with 30+ agents, N of them streaming at once (a stand-in claude that emits a step every
 * 700 ms). Renderer, GPU and main CPU averaged over 20 s in front, then behind another app (away),
 * plus a CPU profile of the renderer (top self-time). Opt-in:
 *   COVE_PERF_DATA=<data_copy folder> APP_CPU=1 [APP_CPU_PROJECT=opencrew] [APP_CPU_STREAMING=8]
 *   [APP_CPU_OUT=<folder for the profile json>] [COVE_APP_OUT=<an older build's out/>]
 * Opens a real window: do not run it while someone works on the Mac.
 */
const DATA = process.env.COVE_PERF_DATA
const PROJECT = process.env.APP_CPU_PROJECT ?? 'opencrew'
const STREAMING = Number(process.env.APP_CPU_STREAMING ?? 8)
const OUT = process.env.APP_CPU_OUT
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', '..', 'out')
const FAKE = `#!${process.execPath}
const a = process.argv.slice(2)
if (a[0] === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (a[0] === 'auth' && a[1] === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (a[0] === 'mcp' || a[0] === 'update') process.exit(0)
if (a.includes('text')) { console.log('Header'); process.exit(0) }
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-cpu', model: 'claude-opus-5-5', tools: [] })
let n = 0
process.stdin.on('data', () => {})
setInterval(() => {
  n++
  const id = 'tu' + n
  out({ type: 'assistant', message: { id: 'm' + n, role: 'assistant', model: 'claude-opus-5-5', content: [
    { type: 'text', text: 'Working through step ' + n + ' of the change, reading files and running the checks.' },
    { type: 'tool_use', id, name: 'Bash', input: { command: 'echo step ' + n, description: 'Run step ' + n } }
  ] } })
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'step ' + n }] } })
}, 700)
`
test.skip(!DATA || process.env.APP_CPU !== '1', 'set COVE_PERF_DATA and APP_CPU=1')

/* eslint-disable @typescript-eslint/no-explicit-any */
test('real data: Superagent CPU, visible, agents streaming', async () => {
  test.setTimeout(900_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-cpu-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const fake = mkdtempSync(join(tmpdir(), 'cove-cpu-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const app = await electron.launch({
    args: [join(APP_OUT, 'main', 'index.js')],
    env: { ...process.env, COVE_USER_DATA: data, COVE_E2E_CLAUDE_BIN: join(fake, 'claude'), NODE_ENV: 'production' }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 60_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel.getByTestId('conductor-session').first()).toBeVisible({ timeout: 60_000 })
    const started = await page.evaluate(
      async ([proj, n]) => {
        const tree = await window.cove.storeTree()
        const w = tree.flatMap((g: any) => g.workspaces).find((x: any) => x.name === proj)
        const st = await window.cove.conductorGet(w.id)
        const pick = st.sessions.filter((x: any) => x.status !== 'closed' && !x.ask).slice(0, n as number)
        let ok = 0
        for (const s of pick) if ((await window.cove.conductorSend(s.chatId, 'Carry on, please.')).ok) ok++
        return ok
      },
      [PROJECT, STREAMING] as [string, number]
    )
    // Past the start-up burst (every agent's git and ship facts are read once): APP_CPU_SETTLE seconds.
    await page.waitForTimeout(Number(process.env.APP_CPU_SETTLE ?? 8) * 1000)
    const info = await page.evaluate(() => ({
      cards: document.querySelectorAll('[data-testid=conductor-session]').length,
      working: document.querySelectorAll('[data-testid=conductor-session][data-state=working]').length,
      loops: document.getAnimations().filter((a) => (a.effect as any)?.getComputedTiming?.().iterations === Infinity && a.playState === 'running').length,
      dom: document.getElementsByTagName('*').length,
      loopNames: document
        .getAnimations()
        .filter((a) => (a.effect as any)?.getComputedTiming?.().iterations === Infinity && a.playState === 'running')
        .map((a) => {
          const t = (a.effect as KeyframeEffect | null)?.target as Element | null
          return `${(a as CSSAnimation).animationName ?? '?'}@${t?.className?.toString().slice(0, 40) ?? '?'}`
        })
    }))
    console.log('SCENE', JSON.stringify({ started, ...info }))
    // APP_CPU_CSS: a stylesheet put in before sampling, to try a cheaper look on the same scene.
    if (process.env.APP_CPU_CSS)
      await page.evaluate((css) => {
        const st = document.createElement('style')
        st.textContent = css
        document.head.appendChild(st)
      }, process.env.APP_CPU_CSS)
    const send = (ch: string, v: boolean): Promise<void> =>
      app
        .evaluate(({ BrowserWindow }, a) => {
          BrowserWindow.getAllWindows()[0].webContents.send(a.c, a.v)
          return true
        }, { c: ch, v })
        .then(() => undefined)
    // % of ONE core (Activity Monitor's scale) from cumulative CPU seconds: Electron's percentCPUUsage is
    // divided by the core count, so 2.6 there is ~47 % of a core.
    const cum = (): Promise<Record<string, number>> =>
      app.evaluate(({ app }) => {
        const o: Record<string, number> = {}
        for (const p of app.getAppMetrics()) o[p.type] = (o[p.type] ?? 0) + (p.cpu.cumulativeCPUUsage ?? 0)
        return o
      })
    const sample = async (label: string, secs = 20): Promise<void> => {
      await page.waitForTimeout(2500)
      const a0 = await cum()
      const t0 = Date.now()
      await page.waitForTimeout(secs * 1000)
      const a1 = await cum()
      const wall = (Date.now() - t0) / 1000
      const out = Object.fromEntries(Object.keys(a1).map((k) => [k, Math.round(((a1[k] - (a0[k] ?? 0)) / wall) * 100)]))
      console.log('CPU% of one core', label, JSON.stringify(out))
    }
    // IPC into the window: messages and bytes per channel over 10 s (main's webContents.send).
    await app.evaluate(({ BrowserWindow }) => {
      const wc = BrowserWindow.getAllWindows()[0].webContents
      const g = globalThis as any
      g.__ipc = new Map<string, [number, number]>()
      const orig = wc.send.bind(wc)
      g.__ipcOrig = orig
      wc.send = (ch: string, ...a: unknown[]) => {
        let n = 0
        try { n = JSON.stringify(a).length } catch { n = 0 }
        if (ch === 'conductor:changed') {
          const w = String((a[0] as any)?.workspaceId ?? '?').slice(0, 8)
          g.__ws = g.__ws ?? new Map()
          g.__ws.set(w, (g.__ws.get(w) ?? 0) + 1)
        }
        const e = g.__ipc.get(ch) ?? [0, 0]
        e[0]++; e[1] += n
        g.__ipc.set(ch, e)
        return orig(ch, ...a)
      }
    })
    await sample('front')
    const ipc = await app.evaluate(() => [...((globalThis as any).__ipc as Map<string, [number, number]>).entries()])
    console.log('CHANGED by workspace', JSON.stringify(await app.evaluate(() => [...((globalThis as any).__ws ?? new Map()).entries()])))
    console.log('IPC per second over ~22 s (msgs, KB):')
    for (const [ch, [n, b]] of ipc.sort((a, b) => b[1][1] - a[1][1]).slice(0, 10))
      console.log('  ', ch.padEnd(36), (n / 22).toFixed(1).padStart(6), 'msg/s', (b / 22 / 1024).toFixed(0).padStart(6), 'KB/s')
    const psNow = (): string =>
      execFileSync('/bin/ps', ['-axo', 'pid=,pcpu=,args='], { encoding: 'utf8', maxBuffer: 16e6 })
        .split('\n').filter((l) => l.includes(data) || l.includes('--type=gpu-process'))
        .map((l) => l.trim().slice(0, 60)).slice(0, 6).join(' | ')
    console.log('PS', psNow())
    // CPU profile of the renderer while in front
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Profiler.enable')
    await cdp.send('Profiler.setSamplingInterval', { interval: 500 })
    await cdp.send('Profiler.start')
    await app.evaluate(async () => {
      const inspector = (process as any).getBuiltinModule('node:inspector')
      const g = globalThis as any
      g.__mainSession = new inspector.Session()
      g.__mainSession.connect()
      await new Promise((r) => g.__mainSession.post('Profiler.enable', r))
      await new Promise((r) => g.__mainSession.post('Profiler.setSamplingInterval', { interval: 500 }, r))
      await new Promise((r) => g.__mainSession.post('Profiler.start', r))
      return true
    })
    await page.waitForTimeout(10_000)
    const mainProfile: any = await app.evaluate(async () => {
      const g = globalThis as any
      const r: any = await new Promise((res) => g.__mainSession.post('Profiler.stop', (_e: unknown, v: unknown) => res(v)))
      g.__mainSession.disconnect()
      return r.profile
    })
    const { profile } = (await cdp.send('Profiler.stop')) as any
    if (OUT) {
      mkdirSync(OUT, { recursive: true })
      writeFileSync(join(OUT, 'main.cpuprofile'), JSON.stringify(mainProfile))
    }
    const self = new Map<number, number>()
    const dt: number[] = profile.timeDeltas
    profile.samples.forEach((id: number, i: number) => self.set(id, (self.get(id) ?? 0) + (dt[i] ?? 0)))
    const total = [...self.values()].reduce((a, b) => a + b, 0)
    const byFn = new Map<string, number>()
    for (const n of profile.nodes) {
      const cf = n.callFrame
      const k = `${cf.functionName || '(anon)'} ${cf.url.split('/').pop()}:${cf.lineNumber + 1}`
      byFn.set(k, (byFn.get(k) ?? 0) + (self.get(n.id) ?? 0))
    }
    const top = [...byFn.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15)
    console.log('PROFILE total ms', Math.round(total / 1000), 'of 10000 wall')
    for (const [k, v] of top) console.log('  ', (v / 1000).toFixed(0).padStart(6), 'ms', k)
    if (process.env.APP_CPU_ONLY_PROFILE === '1') {
      // The same window in front with its endless loops (pulses, wires) paused: what they cost.
      const loops = await page.evaluate(() => {
        let n = 0
        for (const a of document.getAnimations())
          if ((a.effect as any)?.getComputedTiming?.().iterations === Infinity && a.playState === 'running') {
            a.pause()
            n++
          }
        return n
      })
      await sample(`front, ${loops} loops paused`)
      if (OUT) {
        mkdirSync(OUT, { recursive: true })
        writeFileSync(join(OUT, 'renderer.cpuprofile'), JSON.stringify(profile))
      }
      return
    }
    // What the native "(program)" time is: a Chromium trace of the renderer, summed by event name.
    const events: any[] = []
    cdp.on('Tracing.dataCollected', (e: any) => events.push(...e.value))
    await cdp.send('Tracing.start', { categories: 'devtools.timeline', transferMode: 'ReportEvents' } as any)
    await page.waitForTimeout(6000)
    const done = new Promise((r) => cdp.once('Tracing.tracingComplete', r))
    await cdp.send('Tracing.end')
    await Promise.race([done, new Promise((r) => setTimeout(r, 25_000))])
    const dur = new Map<string, number>()
    for (const e of events) if (e.ph === 'X' && e.dur) dur.set(e.name, (dur.get(e.name) ?? 0) + e.dur)
    const names = ['UpdateLayoutTree', 'Layout', 'Paint', 'PrePaint', 'Layerize', 'Commit', 'CompositeLayers', 'RasterTask', 'ImageDecodeTask', 'FunctionCall', 'EventDispatch', 'TimerFire', 'FireAnimationFrame', 'HitTest', 'ScheduleStyleRecalculation', 'ParseHTML', 'MinorGC', 'MajorGC', 'ThreadControllerImpl::RunTask', 'ProxyMain::BeginMainFrame', 'Animation::Update', 'IntersectionObserverController::computeIntersections', 'ResizeObserver', 'UpdateLayer']
    console.log('TRACE ms in 6 s (summed over threads)')
    for (const n of names) if (dur.get(n)) console.log('  ', String(Math.round(dur.get(n)! / 1000)).padStart(6), n)
    const topAll = [...dur.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12)
    console.log('TRACE top events:', topAll.map(([k, v]) => `${k}=${Math.round(v / 1000)}`).join(', '))
    if (OUT) {
      mkdirSync(OUT, { recursive: true })
      writeFileSync(join(OUT, 'renderer.cpuprofile'), JSON.stringify(profile))
    }
    // The agent opened beside Main (its real chat docked, still streaming), then a second one.
    const hero = panel.locator('[data-testid=conductor-session][data-state=working]').first()
    await hero.click()
    await page.waitForTimeout(3000)
    console.log('OPEN', JSON.stringify(await page.evaluate(() => ({ dom: document.getElementsByTagName('*').length, msgs: document.querySelectorAll('.easy-msg, [data-msg]').length }))))
    await sample('front, agent opened')
    await send('app:focus', false)
    await sample('away, agent opened')
  } finally {
    await app.close()
  }
})
