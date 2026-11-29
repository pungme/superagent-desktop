/* eslint-disable @typescript-eslint/explicit-function-return-type -- plain JS, no annotations to give */
// Six agents each start a heavy job (a vitest suite of this repo) at the same moment: all at once
// (before the gate), then through the gate's policy (defaultSlots for this Mac: 2 at once). Samples
// the Mac's load average and CPU every second. The queue itself is unit-tested (heavy-gate.test.ts);
// this measures what the policy does to the Mac.
//
//   node scripts/governor-bench.mjs [agents=6] [slots=auto]
import { spawn } from 'child_process'
import { cpus, loadavg, availableParallelism } from 'os'

const agents = Number(process.argv[2] || 6)
const cores = availableParallelism()
const auto = cores < 6 ? 1 : Math.min(4, Math.max(2, Math.floor(cores / 8)))
const slots = process.argv[3] && process.argv[3] !== 'auto' ? Number(process.argv[3]) : auto
// What an agent runs before it reports: both type checks and a test suite (~25 s alone here).
const JOB =
  process.env.BENCH_JOB ||
  'npx tsc --noEmit -p tsconfig.node.json --composite false && npx tsc --noEmit -p tsconfig.web.json --composite false && npx vitest run src/shared --reporter=dot'

function cpuNow() {
  let idle = 0
  let total = 0
  for (const c of cpus()) {
    idle += c.times.idle
    total += c.times.user + c.times.nice + c.times.sys + c.times.idle + c.times.irq
  }
  return { idle, total }
}

function job() {
  return new Promise((res) => {
    const t = Date.now()
    const p = spawn('sh', ['-c', JOB], {
      stdio: 'ignore',
      env: { ...process.env, FORCE_COLOR: '0' }
    })
    p.on('close', (code) => res({ ms: Date.now() - t, code }))
  })
}

async function scenario(limit) {
  const samples = []
  let last = cpuNow()
  let live = 0
  let peakLive = 0
  const timer = setInterval(() => {
    const c = cpuNow()
    samples.push({
      load1: loadavg()[0],
      cpu: 1 - (c.idle - last.idle) / (c.total - last.total),
      live
    })
    last = c
  }, 1000)
  const start = Date.now()
  const loadBefore = loadavg()[0]
  let free = limit
  const wait = []
  const take = () => (free > 0 ? (free--, Promise.resolve()) : new Promise((r) => wait.push(r)))
  const give = () => (wait.length ? wait.shift()() : free++)
  const results = await Promise.all(
    Array.from({ length: agents }, async () => {
      const asked = Date.now()
      await take()
      const waited = Date.now() - asked
      live++
      peakLive = Math.max(peakLive, live)
      const r = await job()
      live--
      give()
      return { ...r, waited }
    })
  )
  clearInterval(timer)
  const wall = Date.now() - start
  const peakLoad = Math.max(...samples.map((s) => s.load1))
  const meanCpu = samples.reduce((a, s) => a + s.cpu, 0) / samples.length
  const peakCpu = Math.max(...samples.map((s) => s.cpu))
  return {
    limit: Number.isFinite(limit) ? limit : 'none',
    wallSeconds: Math.round(wall / 100) / 10,
    loadBefore: Math.round(loadBefore * 10) / 10,
    peakLoad1: Math.round(peakLoad * 10) / 10,
    peakLoadRise: Math.round((peakLoad - loadBefore) * 10) / 10,
    meanCpuPct: Math.round(meanCpu * 100),
    peakCpuPct: Math.round(peakCpu * 100),
    peakJobsAtOnce: peakLive,
    jobSeconds: results.map((r) => Math.round(r.ms / 100) / 10),
    waitedSeconds: results.map((r) => Math.round(r.waited / 100) / 10),
    failed: results.filter((r) => r.code !== 0).length
  }
}

const settle = () => new Promise((r) => setTimeout(r, 20_000))
console.log(JSON.stringify({ cores, agents, job: JOB }))
const before = await scenario(Infinity)
console.log('BENCH before', JSON.stringify(before))
await settle()
const after = await scenario(slots)
console.log('BENCH after', JSON.stringify(after))
