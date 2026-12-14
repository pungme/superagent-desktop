// Per-step cost of "after an action, wait for the screen, take the picture", before and after T1.
// Posts NO events and touches no app: a window of its own changes on a timer, standing in for an
// app that answers an action after N ms. Capture, thumbnail and JPEG costs are the real ones on
// this Mac. Run:  node scripts/computer-step-bench.mjs [runsPerProfile]
// (needs Screen Recording for the Electron binary it starts; prints a table and writes JSON.)
if (process.env.BENCH_ALLOW_SCREEN !== '1') {
  console.log(
    "This takes real pictures of the display (in memory only). Run it only when the Mac's owner agreed: BENCH_ALLOW_SCREEN=1 node scripts/computer-step-bench.mjs"
  )
  process.exit(0)
}
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const here = dirname(fileURLToPath(import.meta.url))
const app = join(here, '..')
const out = process.env.BENCH_OUT || join(app, '..', '..', '.superagent', 'skydive', 'bench')
mkdirSync(out, { recursive: true })
const require = createRequire(import.meta.url)
const esbuild = require('esbuild')
esbuild.buildSync({
  entryPoints: [join(app, 'src/main/computer-timing.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: join(out, 'timing.cjs')
})
const main = join(out, 'bench-main.cjs')
writeFileSync(
  main,
  String.raw`
const { app, BrowserWindow, desktopCapturer, screen } = require('electron')
const { writeFileSync } = require('fs')
const { settleScreen, WATCH_SIZE, median } = require(${JSON.stringify(join(out, 'timing.cjs'))})
const RUNS = Number(process.env.BENCH_RUNS || 15)
// The five canned "tasks": what the app does after the action, in ms, and how big the visible change is.
const PROFILES = [
  { name: 'Calculator: press a digit', delay: 30, box: [120, 40] },
  { name: 'TextEdit: type a character', delay: 45, box: [14, 22] },
  { name: 'Finder: open a folder', delay: 140, box: [500, 300] },
  { name: 'TextEdit: Save dialog opens', delay: 260, box: [520, 340] },
  { name: 'Calculator: press with no visible effect', delay: 0, box: null }
]
const OLD_SETTLE = 450
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function thumb(size) {
  const d = screen.getPrimaryDisplay()
  const s = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size })
  return s.find((x) => x.display_id === String(d.id)) || s[0]
}
async function grabWatch() {
  const src = await thumb(WATCH_SIZE)
  if (!src || src.thumbnail.isEmpty()) return null
  return new Uint8Array(src.thumbnail.toBitmap({ scaleFactor: 1 }))
}
async function fullShot() {
  const d = screen.getPrimaryDisplay()
  const w = Math.min(1440, d.bounds.width)
  const size = { width: w, height: Math.round((w * d.bounds.height) / d.bounds.width) }
  let t = performance.now()
  const src = await thumb(size)
  const capture = performance.now() - t
  t = performance.now()
  const jpeg = src.thumbnail.toJPEG(72)
  return { capture, encode: performance.now() - t, bytes: jpeg.length }
}
app.whenReady().then(async () => {
  const d = screen.getPrimaryDisplay()
  app.dock && app.dock.hide()
  const all = []
  const blind = (await grabWatch()) === null
  if (blind) { console.log('NO_CAPTURE'); app.exit(2); return }
  // No window is shown: the "app" answers an action after N ms by drawing a box into the
  // captured thumbnail (the capture itself is the real one). Nothing appears on the screen.
  let appAnswersAt = Infinity
  let box = null
  const paint = (bm) => {
    if (!box || performance.now() < appAnswersAt) return bm
    const out = bm.slice()
    const W = WATCH_SIZE.width
    const k = W / screen.getPrimaryDisplay().bounds.width
    const bw = Math.max(1, Math.round(box[0] * k)), bh = Math.max(1, Math.round(box[1] * k))
    for (let y = 20; y < 20 + bh; y++) for (let x = 20; x < 20 + bw; x++) { const i = (y * W + x) * 4; out[i] = out[i + 1] = out[i + 2] = out[i] > 128 ? 0 : 255 }
    return out
  }
  const grabPainted = async () => { const g = await grabWatch(); return g && paint(g) }
  for (const p of PROFILES) {
    const rows = []
    for (let i = 0; i < RUNS; i++) {
      box = p.box
      const before = await grabWatch()
      let t0 = performance.now()
      appAnswersAt = t0 + p.delay
      const r = await settleScreen(before, grabPainted)
      const settledAt = performance.now() - t0
      const shot1 = await fullShot()
      const afterTotal = performance.now() - t0
      t0 = performance.now()
      appAnswersAt = t0 + p.delay
      await sleep(OLD_SETTLE)
      await fullShot()
      const beforeTotal = performance.now() - t0
      rows.push({ settledAt, how: r.how, afterTotal, beforeTotal, capture: shot1.capture, encode: shot1.encode, looks: r.looks })
    }
    all.push({ name: p.name, delay: p.delay, rows })
  }
  const table = all.map((p) => ({
    task: p.name,
    appAnswersAfterMs: p.delay,
    beforeMedianMs: Math.round(median(p.rows.map((r) => r.beforeTotal))),
    afterMedianMs: Math.round(median(p.rows.map((r) => r.afterTotal))),
    settleMedianMs: Math.round(median(p.rows.map((r) => r.settledAt))),
    captureMedianMs: Math.round(median(p.rows.map((r) => r.capture))),
    encodeMedianMs: Math.round(median(p.rows.map((r) => r.encode))),
    howSettled: [...new Set(p.rows.map((r) => r.how))].join('/'),
    savedPct: Math.round(100 * (1 - median(p.rows.map((r) => r.afterTotal)) / median(p.rows.map((r) => r.beforeTotal))))
  }))
  writeFileSync(process.env.BENCH_JSON, JSON.stringify({ display: d.bounds, scale: d.scaleFactor, runs: RUNS, table, raw: all }, null, 1))
  app.exit(0)
})
`
)
const json = join(out, 'bench.json')
const electron = require('electron')
const r = spawnSync(electron, [main], {
  env: { ...process.env, BENCH_JSON: json, BENCH_RUNS: process.argv[2] || '15' },
  encoding: 'utf8',
  timeout: 300_000
})
if (r.stdout?.includes('NO_CAPTURE') || r.status === 2) {
  console.log('The screen could not be captured (Screen Recording for Electron?).')
  process.exit(2)
}
if (r.status !== 0) {
  console.log(r.stderr?.slice(-800))
  process.exit(1)
}
const { table, display, scale } = JSON.parse(
  await (await import('node:fs/promises')).readFile(json, 'utf8')
)
console.log('display', display.width + 'x' + display.height, '@' + scale + 'x')
console.table(table)
