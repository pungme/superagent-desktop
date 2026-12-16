// T3: what one computer-use step costs with the live stream (native/screenstream), against the
// numbers of computer-step-bench.mjs (Electron capture ~280 ms, fixed pause 250-450 ms).
// Posts NO events and touches no app. A 48x48 window of its own in the bottom-left corner of the
// main display changes colour N ms after each "action", standing in for an app that answers; the
// stream sees that real change. Frames stay in memory. Also samples the helper's CPU, idle and
// while the square changes. Needs native/screenstream built and Screen Recording for Electron.
//   BENCH_ALLOW_SCREEN=1 node scripts/computer-stream-bench.mjs [runsPerProfile]
if (process.env.BENCH_ALLOW_SCREEN !== '1') {
  console.log(
    "This streams the display (in memory only) and shows a small square in a corner. Run it only when the Mac's owner agreed: BENCH_ALLOW_SCREEN=1 node scripts/computer-stream-bench.mjs"
  )
  process.exit(0)
}
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const here = dirname(fileURLToPath(import.meta.url))
const app = join(here, '..')
const helper = join(app, 'native', 'screenstream')
if (!existsSync(helper)) {
  console.log('native/screenstream is not built: run native/build.sh first.')
  process.exit(2)
}
const out = process.env.BENCH_OUT || join(app, '..', '..', '.superagent', 'skydive', 'bench')
mkdirSync(out, { recursive: true })
const require = createRequire(import.meta.url)
const esbuild = require('esbuild')
for (const [entry, file] of [
  ['src/main/computer-timing.ts', 'timing.cjs'],
  ['src/main/screen-stream.ts', 'stream.cjs']
])
  esbuild.buildSync({ entryPoints: [join(app, entry)], bundle: true, platform: 'node', format: 'cjs', outfile: join(out, file) })
const main = join(out, 'stream-bench-main.cjs')
writeFileSync(
  main,
  String.raw`
const { app, BrowserWindow, nativeImage, screen } = require('electron')
const { execFileSync } = require('child_process')
const { writeFileSync } = require('fs')
const { settleFromChanges, stableFloor, pauseAfter, median } = require(${JSON.stringify(join(out, 'timing.cjs'))})
const { ScreenStream } = require(${JSON.stringify(join(out, 'stream.cjs'))})
const RUNS = Number(process.env.BENCH_RUNS || 15)
const PROFILES = [
  { name: 'Calculator: press a digit', delay: 30, kind: 'click' },
  { name: 'TextEdit: type a character', delay: 45, kind: 'type' },
  { name: 'Finder: open a folder', delay: 140, kind: 'click' },
  { name: 'TextEdit: Save dialog opens', delay: 260, kind: 'click' },
  { name: 'Calculator: press with no visible effect', delay: null, kind: 'click' }
]
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const cpu = (pid) => Number(execFileSync('/bin/ps', ['-o', '%cpu=', '-p', String(pid)], { encoding: 'utf8' }).trim() || 0)
app.whenReady().then(async () => {
  app.dock && app.dock.hide()
  const d = screen.getPrimaryDisplay()
  const sq = new BrowserWindow({ x: d.bounds.x + 4, y: d.bounds.y + d.bounds.height - 120, width: 48, height: 48,
    frame: false, show: false, focusable: false, skipTaskbar: true, backgroundColor: '#ffffff', alwaysOnTop: true })
  await sq.loadURL('data:text/html,<body style="margin:0;background:#fff"></body>')
  sq.showInactive()
  let on = false
  const flip = () => { on = !on; sq.webContents.executeJavaScript('document.body.style.background="' + (on ? '#000' : '#fff') + '"') }
  const w = Math.min(1440, d.bounds.width)
  const size = { width: w, height: Math.round((w * d.bounds.height) / d.bounds.width) }
  const s = new ScreenStream({ bin: ${JSON.stringify(helper)}, displayId: d.id, ...size })
  // In the app, changes wholly inside Superagent's own windows are left out (its chats animate all
  // the time). This bench runs beside the real Superagent, whose windows it cannot list, so it keeps
  // only changes that touch the test square: the same effect on a desk where only the app moves.
  const k = size.width / d.bounds.width
  const sqPx = [4 * k, (d.bounds.height - 120) * k, 48 * k, 48 * k]
  s.ignore = (r) => r[0] + r[2] < sqPx[0] || r[0] > sqPx[0] + sqPx[2] || r[1] + r[3] < sqPx[1] || r[1] > sqPx[1] + sqPx[3]
  if (!(await s.start())) { console.log('NO_STREAM ' + s.why); app.exit(2); return }
  await sleep(500)
  const pid = s['child'].pid
  // Idle CPU: 5 s of a still screen.
  await sleep(1000)
  const idle = []
  for (let i = 0; i < 5; i++) { await sleep(1000); idle.push(cpu(pid)) }
  const all = []
  const busy = []
  for (const p of PROFILES) {
    const rows = []
    for (let i = 0; i < RUNS; i++) {
      await sleep(250)
      const t0 = Date.now()
      if (p.delay !== null) setTimeout(flip, p.delay)
      // As the app does: already moving just before the action (within 150 ms) keeps the fixed pause.
      const lc = s.lastChange()
      const busyBefore = lc !== null && lc > t0 - 150
      const r = busyBefore
        ? (await sleep(pauseAfter(p.kind, false)), { how: 'busy' })
        : await settleFromChanges(t0, () => s.lastChange(), { unchangedMs: pauseAfter(p.kind, false), minMs: stableFloor(p.kind) })
      const settled = Date.now() - t0
      const ts = Date.now()
      // In the app a look asks for the screen as of right after the windows were listed.
      const f = await s.snap(600, ts)
      const look = Date.now() - ts
      const te = Date.now()
      const img = f && nativeImage.createFromBitmap(f.bgra, { width: f.width, height: f.height })
      const jpeg = img && img.toJPEG(72)
      const encode = Date.now() - te
      rows.push({ settled, how: r.how, look, encode, total: Date.now() - t0, bytes: jpeg ? jpeg.length : 0, fresh: f ? f.asOf >= ts - 26 : false })
      busy.push(cpu(pid))
    }
    all.push({ name: p.name, delay: p.delay, kind: p.kind, rows })
  }
  s.stop()
  sq.destroy()
  // The old step (computer-step-bench.mjs, measured 2026-12-14 on this Mac): fixed pause + ~280 ms capture + ~4 ms encode.
  const OLD_CAPTURE = Number(process.env.OLD_CAPTURE_MS || 279)
  const table = all.map((p) => {
    const m = (k) => Math.round(median(p.rows.map((r) => r[k])))
    const old = pauseAfter(p.kind, false) + OLD_CAPTURE + 4
    return { task: p.name, appAnswersAfterMs: p.delay, settleMs: m('settled'), lookMs: m('look'), encodeMs: m('encode'),
      totalMs: m('total'), oldStepMs: old, savedPct: Math.round(100 * (1 - m('total') / old)),
      howSettled: [...new Set(p.rows.map((r) => r.how))].join('/'), allFresh: p.rows.every((r) => r.fresh) }
  })
  const cpuIdle = Math.round(median(idle) * 10) / 10, cpuBusy = Math.round(median(busy) * 10) / 10
  writeFileSync(process.env.BENCH_JSON, JSON.stringify({ display: d.bounds, scale: d.scaleFactor, size, runs: RUNS, cpuIdle, cpuBusy, table, raw: all }, null, 1))
  app.exit(0)
})
`
)
const json = join(out, 'stream-bench.json')
const electron = require('electron')
const r = spawnSync(electron, [main], {
  env: { ...process.env, BENCH_JSON: json, BENCH_RUNS: process.argv[2] || '15' },
  encoding: 'utf8',
  timeout: 300_000
})
if (r.stdout?.includes('NO_STREAM')) {
  console.log('The stream did not start:', r.stdout.trim())
  process.exit(2)
}
if (r.status !== 0) {
  console.log(r.stderr?.slice(-800))
  process.exit(1)
}
const res = JSON.parse(await (await import('node:fs/promises')).readFile(json, 'utf8'))
console.log('display', res.display.width + 'x' + res.display.height, '@' + res.scale + 'x', 'stream', res.size.width + 'x' + res.size.height)
console.log('helper CPU: idle', res.cpuIdle + '%', 'while changing', res.cpuBusy + '%')
console.table(res.table)
