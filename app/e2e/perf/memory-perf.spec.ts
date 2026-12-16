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
 * The window's memory over a long run: N agents streaming real sessions, the person opening one
 * agent after another, the Conductor on screen.
 *
 *   PERF=1 COVE_PERF_DATA=<copies of cove.db + transcripts.sqlite> npx playwright test e2e/perf/memory-perf.spec.ts
 *
 * Every MEM_SAMPLE_S (60) seconds for MEM_MINUTES (30): the main window renderer's resident size,
 * its V8 heap after a GC, DOM nodes, JS event listeners, how many renderer processes the app has
 * and how many browser panes main holds. A heap snapshot at the start and the end is summed by
 * constructor and the difference printed: what grew. MEM_OUT=<dir> keeps memory.json and the
 * summaries. MEM_BROWSE=1 makes each opened agent's chat open a page first (a pane per agent).
 */
const DATA = process.env.COVE_PERF_DATA
const AGENTS = Number(process.env.STREAM_AGENTS || 17)
const MINUTES = Number(process.env.MEM_MINUTES || 30)
const SAMPLE_S = Number(process.env.MEM_SAMPLE_S || 60)
const OUT = process.env.MEM_OUT

type Summary = Map<string, { n: number; bytes: number }>

/** The strings of a snapshot, by what they start with (a data: URL, JSON of an event, a path…). */
const stringKinds: Record<string, { n: number; mb: number }> = {}
const bigStrings: { mb: number; head: string }[] = []
function kindOf(s: string): string {
  if (s.startsWith('data:'))
    return s.slice(0, s.indexOf(',') > 0 ? Math.min(s.indexOf(','), 30) : 20)
  if (s.startsWith('blob:')) return 'blob:'
  if (s.startsWith('{') || s.startsWith('['))
    return 'json ' + s.slice(0, 24).replace(/[^a-z_":{[ ]/gi, '')
  if (s.startsWith('/')) return 'path'
  if (s.startsWith('http')) return 'url'
  return s.length > 2000 ? 'long text' : 'short'
}

async function heapSummary(cdp: CDPSession, saveTo?: string): Promise<Summary> {
  for (const k of Object.keys(stringKinds)) delete stringKinds[k]
  bigStrings.length = 0
  await cdp.send('HeapProfiler.collectGarbage')
  const chunks: string[] = []
  const on = (e: { chunk: string }): void => void chunks.push(e.chunk)
  cdp.on('HeapProfiler.addHeapSnapshotChunk', on)
  await cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false })
  cdp.off('HeapProfiler.addHeapSnapshotChunk', on)
  const raw = chunks.join('')
  if (saveTo) writeFileSync(saveTo, raw)
  const snap = JSON.parse(raw)
  const f = snap.snapshot.meta.node_fields as string[]
  const types = snap.snapshot.meta.node_types[0] as string[]
  const w = f.length
  const iT = f.indexOf('type')
  const iN = f.indexOf('name')
  const iS = f.indexOf('self_size')
  const by: Summary = new Map()
  for (let i = 0; i < snap.nodes.length; i += w) {
    const t = types[snap.nodes[i + iT]]
    let name = snap.strings[snap.nodes[i + iN]] as string
    if (t === 'string' && snap.nodes[i + iS] > 1000) {
      const str = String(snap.strings[snap.nodes[i + iN]])
      const k = kindOf(str)
      const e = (stringKinds[k] ??= { n: 0, mb: 0 })
      e.n++
      e.mb += snap.nodes[i + iS] / 1048576
      if (snap.nodes[i + iS] > 300_000)
        bigStrings.push({ mb: +(snap.nodes[i + iS] / 1048576).toFixed(2), head: str.slice(0, 100) })
    }
    if (t === 'string' || t === 'concatenated string' || t === 'sliced string') name = `(${t})`
    else if (t === 'code' || t === 'hidden' || t === 'number') name = `(${t})`
    else if (t === 'array' || t === 'closure') name = `(${t}) ${name.slice(0, 40)}`
    else if (t === 'native') name = `(native) ${name.replace(/ .*/, '').slice(0, 40)}`
    const e = by.get(name) ?? { n: 0, bytes: 0 }
    e.n++
    e.bytes += snap.nodes[i + iS]
    by.set(name, e)
  }
  return by
}

/** Chromium's own accounting of the window's process: V8, Blink (DOM, strings), images, Skia, malloc… */
async function nativeBreakdown(cdp: CDPSession, pid: number): Promise<Record<string, number>> {
  const events: {
    ph: string
    pid: number
    args?: {
      dumps?: { allocators?: Record<string, { attrs?: Record<string, { value: string }> }> }
    }
  }[] = []
  const on = (e: { value: typeof events }): void => void events.push(...e.value)
  cdp.on('Tracing.dataCollected', on as never)
  try {
    await cdp.send('Tracing.start', {
      traceConfig: {
        includedCategories: ['disabled-by-default-memory-infra'],
        excludedCategories: ['*'],
        memoryDumpConfig: { triggers: [] }
      },
      transferMode: 'ReportEvents'
    } as never)
    await cdp.send('Tracing.requestMemoryDump' as never, { levelOfDetail: 'detailed' } as never)
    const done = new Promise<void>((r) => cdp.once('Tracing.tracingComplete', () => r()))
    await cdp.send('Tracing.end')
    await done
  } catch (e) {
    console.log('MEMPERF no memory-infra', String(e).slice(0, 200))
    return {}
  } finally {
    cdp.off('Tracing.dataCollected', on as never)
  }
  const out: Record<string, number> = {}
  for (const ev of events) {
    if (ev.ph !== 'v' || ev.pid !== pid) continue
    const al = ev.args?.dumps?.allocators ?? {}
    for (const [name, a] of Object.entries(al)) {
      // Top-level allocators and their first children (blink_gc, partition_alloc/partitions/…).
      if (name.split('/').length > 3) continue
      const v = a.attrs?.effective_size?.value ?? a.attrs?.size?.value
      if (!v) continue
      const mb = parseInt(v, 16) / 1048576
      if (mb >= 1) out[name] = Math.round(mb)
    }
  }
  return out
}

function diff(a: Summary, b: Summary): { k: string; dn: number; dmb: number }[] {
  const keys = new Set([...a.keys(), ...b.keys()])
  return [...keys]
    .map((k) => {
      const x = a.get(k) ?? { n: 0, bytes: 0 }
      const y = b.get(k) ?? { n: 0, bytes: 0 }
      return { k, dn: y.n - x.n, dmb: +((y.bytes - x.bytes) / 1048576).toFixed(2) }
    })
    .sort((p, q) => Math.abs(q.dmb) - Math.abs(p.dmb))
    .slice(0, 30)
}

function top(s: Summary): { k: string; n: number; mb: number }[] {
  return [...s.entries()]
    .sort((p, q) => q[1].bytes - p[1].bytes)
    .slice(0, 30)
    .map(([k, v]) => ({ k, n: v.n, mb: +(v.bytes / 1048576).toFixed(1) }))
}

test('window memory over a long run: agents streaming, agents opened one after another', async () => {
  test.skip(process.env.PERF !== '1' || !DATA, 'set PERF=1 and COVE_PERF_DATA')
  test.setTimeout((MINUTES + 15) * 60_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-mem-'))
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
    args: [process.env.PERF_APP_MAIN || join(__dirname, '..', '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: fake,
      COVE_E2E_LOAD: load,
      COVE_NO_GIT_FETCH: '1',
      REPLAY_DIR: replay,
      NODE_ENV: 'production',
      ...(process.env.MEM_PANE_IDLE_MS
        ? { COVE_E2E_PANE_IDLE_MS: process.env.MEM_PANE_IDLE_MS }
        : {})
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
    await ev(app, ({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => !x.isAlwaysOnTop())!
      w.setSize(1440, 900)
      w.webContents.setBackgroundThrottling(false)
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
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
    for (const id of picked.ids)
      await page.evaluate((c) => void window.cove.conductorSend(c, 'Keep going.'), id)
    const readLog = (): string =>
      existsSync(join(replay, 'log')) ? readFileSync(join(replay, 'log'), 'utf8') : ''
    await expect
      .poll(() => (readLog().match(/ started$/gm) ?? []).length, { timeout: 90_000 })
      .toBeGreaterThanOrEqual(Math.ceil(picked.ids.length * 0.8))
    report.streaming = (readLog().match(/ started$/gm) ?? []).length

    const cdp = await page.context().newCDPSession(page)
    await cdp.send('DOM.enable').catch(() => {})
    const sample = async (label: string): Promise<Record<string, number | string>> => {
      await cdp.send('HeapProfiler.collectGarbage')
      const heap = (await cdp.send('Runtime.getHeapUsage')) as {
        usedSize: number
        totalSize: number
      }
      const dom = (await cdp.send('Memory.getDOMCounters').catch(() => null)) as {
        nodes: number
        jsEventListeners: number
        documents: number
      } | null
      const procs = await ev(app, ({ app: a, BrowserWindow, webContents }) => {
        const w = BrowserWindow.getAllWindows().find((x) => !x.isAlwaysOnTop())!
        const pid = w.webContents.getOSProcessId()
        const m = a.getAppMetrics()
        const mine = m.find((p) => p.pid === pid)
        const tabs = m.filter((p) => p.type === 'Tab')
        return {
          windowMB: Math.round((mine?.memory.workingSetSize ?? 0) / 1024),
          renderers: tabs.length,
          renderersMB: Math.round(tabs.reduce((s, p) => s + p.memory.workingSetSize, 0) / 1024),
          gpuMB: Math.round(
            m.filter((p) => p.type === 'GPU').reduce((s, p) => s + p.memory.workingSetSize, 0) /
              1024
          ),
          mainMB: Math.round(
            m.filter((p) => p.type === 'Browser').reduce((s, p) => s + p.memory.workingSetSize, 0) /
              1024
          ),
          webContents: webContents.getAllWebContents().length
        }
      })
      const row = {
        label,
        heapMB: Math.round(heap.usedSize / 1048576),
        ...procs,
        domNodes: dom?.nodes ?? -1,
        listeners: dom?.jsEventListeners ?? -1,
        documents: dom?.documents ?? -1
      }
      console.log('MEMPERF', JSON.stringify(row))
      return row
    }

    const rows: Record<string, number | string>[] = []
    const rows0 = rows
    await page.waitForTimeout(15_000)
    rows.push(await sample('start'))
    const winPid0 = await ev(app, ({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find((x) => !x.isAlwaysOnTop())!
        .webContents.getOSProcessId()
    )
    report.nativeStart = await nativeBreakdown(cdp, winPid0)
    console.log('MEMPERF native start', JSON.stringify(report.nativeStart))
    const snapDir = process.env.MEM_SNAPSHOT_DIR
    if (snapDir) mkdirSync(snapDir, { recursive: true })
    const before = await heapSummary(cdp, snapDir ? join(snapDir, 'start.heapsnapshot') : undefined)
    report.stringKindsStart = Object.entries(stringKinds)
      .sort((p, q) => q[1].mb - p[1].mb)
      .slice(0, 15)
      .map(([k, v]) => ({ k, n: v.n, mb: +v.mb.toFixed(1) }))
    console.log('MEMPERF strings start', JSON.stringify(report.stringKindsStart))
    if (OUT) writeFileSync(join(OUT, 'heap-start.json'), JSON.stringify(top(before), null, 1))

    // The person has been in every project today: each one they open stays mounted.
    if (process.env.MEM_VISIT !== '0') {
      const rows = page.getByTestId('sidebar-conductor-row')
      const n = await rows.count()
      for (let i = 0; i < n; i++) {
        await rows
          .nth(i)
          .locator('.sidebar-conductor-name')
          .click()
          .catch(() => {})
        await page.waitForTimeout(2500)
      }
      await page
        .getByTestId('sidebar-conductor-row')
        .filter({ hasText: topProject.name })
        .first()
        .locator('.sidebar-conductor-name')
        .click()
      await page.waitForTimeout(3000)
      rows0.push(await sample(`after visiting ${n} projects`))
    }

    // The person opens one agent after another (its chat docks beside Main), now and then back to
    // the list, while every agent streams.
    const started = Date.now()
    let k = 0
    let nextSample = started + SAMPLE_S * 1000
    while (Date.now() - started < MINUTES * 60_000) {
      const id = picked.ids[k++ % picked.ids.length]
      const card = page.locator(
        `[data-testid=conductor-panel]:visible .cr[data-chat="${id}"] .cr-open`
      )
      await card
        .first()
        .click({ timeout: 5_000, position: { x: 24, y: 12 } })
        .catch(() => {})
      if (process.env.MEM_BROWSE === '1')
        await page
          .evaluate(([ws, c]) => window.cove.browserNavigate?.(`${ws}::${c}`, 'about:blank'), [
            picked.ws,
            id
          ] as const)
          .catch(() => {})
      await page.waitForTimeout(8_000)
      if (k % 4 === 0) {
        await page.keyboard.press('Escape').catch(() => {})
        await page.waitForTimeout(2_000)
      }
      if (Date.now() >= nextSample) {
        rows.push(await sample(`${Math.round((Date.now() - started) / 60_000)} min`))
        nextSample += SAMPLE_S * 1000
      }
    }
    rows.push(await sample('end'))
    const winPid = await ev(app, ({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find((x) => !x.isAlwaysOnTop())!
        .webContents.getOSProcessId()
    )
    report.native = await nativeBreakdown(cdp, winPid)
    console.log('MEMPERF native', JSON.stringify(report.native))
    const after = await heapSummary(cdp, snapDir ? join(snapDir, 'end.heapsnapshot') : undefined)
    report.stringKinds = Object.entries(stringKinds)
      .sort((p, q) => q[1].mb - p[1].mb)
      .slice(0, 15)
      .map(([k, v]) => ({ k, n: v.n, mb: +v.mb.toFixed(1) }))
    report.bigStrings = bigStrings.sort((p, q) => q.mb - p.mb).slice(0, 15)
    console.log('MEMPERF strings', JSON.stringify(report.stringKinds))
    console.log('MEMPERF big', JSON.stringify(report.bigStrings))
    report.samples = rows
    report.topEnd = top(after)
    report.grew = diff(before, after)
    console.log('MEMPERF grew', JSON.stringify(report.grew))
    console.log('MEMPERF top', JSON.stringify(report.topEnd))
    // Back to projects the window may have let go of (shared/mount-keep.ts): they draw again.
    const others = page.getByTestId('sidebar-conductor-row').filter({ hasNotText: topProject.name })
    const revisit: Record<string, unknown>[] = []
    for (let i = 0; i < Math.min(2, await others.count()); i++) {
      const name = (await others.nth(i).locator('.sidebar-conductor-name').innerText()).trim()
      const t0 = Date.now()
      await others.nth(i).locator('.sidebar-conductor-name').click()
      await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, {
        timeout: 30_000
      })
      const cards = await page.locator('[data-testid=conductor-panel]:visible .cr').count()
      revisit.push({ name, ms: Date.now() - t0, cards })
      if (OUT)
        for (const theme of ['light', 'dark']) {
          await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
          await page.waitForTimeout(600)
          await page.screenshot({ path: join(OUT, `revisit-${i}-${theme}.png`) })
        }
    }
    report.revisit = revisit
    console.log('MEMPERF revisit', JSON.stringify(revisit))
    if (OUT) {
      writeFileSync(join(OUT, 'memory.json'), JSON.stringify(report, null, 1))
      await page.screenshot({ path: join(OUT, 'end.png') })
    }
    await cdp.detach()
  } finally {
    await app.close().catch(() => undefined)
    if (existsSync(tmp)) rmSync(tmp, { recursive: true, force: true })
  }
})
