import { buildSync } from 'esbuild'
import { execFileSync } from 'child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, describe, expect, it } from 'vitest'
import { MAX_LOOKS, StallTracker, stackLine } from './stall-watch'

const at = (fn: string, line = 1): { fn: string; file: string; line: number } => ({ fn, file: 'app.js', line })

describe('StallTracker', () => {
  /** Ticks every 200 ms from `from` to `to` with this heartbeat; how often it asked for a look. */
  const run = (t: StallTracker, beat: number, from: number, to: number): { looks: number; lines: string[] } => {
    const out = { looks: 0, lines: [] as string[] }
    for (let now = from; now <= to; now += 200) {
      const s = t.tick(beat, now)
      if (s.look) {
        out.looks++
        t.add([at('walk', 7)])
      }
      if (s.line) out.lines.push(s.line)
    }
    return out
  }

  it('leaves an app that answers alone', () => {
    const t = new StallTracker(1000, 0)
    for (let now = 200; now < 60_000; now += 200) expect(t.tick(Math.ceil(now / 250), now)).toEqual({})
  })

  it('looks while main is stuck and names what it was in once it is back', () => {
    const t = new StallTracker(1000, 0)
    t.tick(1, 200)
    const stuck = run(t, 1, 400, 3200)
    expect(stuck.looks).toBeGreaterThanOrEqual(2)
    expect(t.tick(2, 3400).line).toMatch(/^stall-trace main~3200ms in \d× walk app\.js:7$/)
    expect(t.tick(3, 3600)).toEqual({})
  })

  it('writes during a hang that does not end, once, and stops looking', () => {
    const t = new StallTracker(1000, 0)
    t.tick(1, 200)
    const r = run(t, 1, 400, 120_000)
    expect(r.lines).toHaveLength(1)
    expect(r.lines[0]).toContain('still stuck')
    expect(r.looks).toBe(MAX_LOOKS)
  })

  it('does not blame main for a Mac that slept', () => {
    const t = new StallTracker(1000, 0)
    t.tick(1, 200)
    expect(t.tick(1, 60_000)).toEqual({})
    expect(t.tick(2, 60_200)).toEqual({})
  })
})

it("leaves Node's own timer frames out of a line", () => {
  expect(stackLine([at('lstatSync', 3), at('listOnTimeout'), at('processTimers')])).toBe('lstatSync app.js:3')
})

describe('the real thread', () => {
  const dir = mkdtempSync(join(tmpdir(), 'stall-watch-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  it('writes the name of the function that holds the main thread, and lets it go on', () => {
    for (const f of ['stall-watch', 'stall-watch-worker'])
      buildSync({ entryPoints: [join(__dirname, `${f}.ts`)], outfile: join(dir, `${f}.js`), bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' })
    const log = join(dir, 'memory.log')
    writeFileSync(
      join(dir, 'main.js'),
      `require('./stall-watch').startStallWatch(${JSON.stringify(join(dir, 'stall-watch-worker.js'))}, ${JSON.stringify(log)})
       function holdsTheThread() { const end = Date.now() + 1500; while (Date.now() < end); }
       setTimeout(holdsTheThread, 700)
       setTimeout(() => { console.log('went on'); process.exit(0) }, 3000)`
    )
    const out = execFileSync(process.execPath, [join(dir, 'main.js')], { env: { ...process.env, COVE_STALL_TRACE_MS: '400' }, timeout: 20_000 })
    expect(String(out)).toContain('went on')
    expect(existsSync(log)).toBe(true)
    expect(readFileSync(log, 'utf8')).toMatch(/stall-trace main~\d+ms.* in .*holdsTheThread main\.js:2/)
  }, 30_000)
})
