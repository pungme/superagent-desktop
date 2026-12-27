import { buildSync } from 'esbuild'
import { execFileSync } from 'child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, describe, expect, it } from 'vitest'
import { MAX_LOOKS, StallTracker, stackLine } from './stall-watch'

const at = (fn: string, line = 1): { fn: string; file: string; line: number } => ({
  fn,
  file: 'app.js',
  line
})

describe('StallTracker', () => {
  /** Ticks every 200 ms from `from` to `to` with this heartbeat; how often it asked for a look. */
  const run = (
    t: StallTracker,
    beat: number,
    from: number,
    to: number
  ): { looks: number; lines: string[] } => {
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
    for (let now = 200; now < 60_000; now += 200)
      expect(t.tick(Math.ceil(now / 250), now)).toEqual({})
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

  it('keeps one look open in a long native call, and still puts the hang on record', () => {
    const t = new StallTracker(1000, 0)
    t.tick(1, 200)
    let looks = 0
    const lines: string[] = []
    for (let now = 400; now <= 15_000; now += 200) {
      const s = t.tick(1, now)
      if (s.look) looks++
      if (s.line) lines.push(s.line)
    }
    expect(looks).toBe(1)
    expect(lines).toEqual([expect.stringMatching(/still stuck.*in one native call/)])
    t.add([at('countWords', 9)], 14_000)
    expect(t.tick(2, 15_200).line).toMatch(/countWords app\.js:9 \[late 14000ms/)
  })

  it('does not blame main for a Mac that slept', () => {
    const t = new StallTracker(1000, 0)
    t.tick(1, 200)
    expect(t.tick(1, 60_000)).toEqual({})
    expect(t.tick(2, 60_200)).toEqual({})
  })
})

it("leaves Node's own timer frames out of a line", () => {
  expect(stackLine([at('lstatSync', 3), at('listOnTimeout'), at('processTimers')])).toBe(
    'lstatSync app.js:3'
  )
})

describe('the real thread', () => {
  const dir = mkdtempSync(join(tmpdir(), 'stall-watch-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  for (const f of ['stall-watch', 'stall-watch-worker'])
    buildSync({
      entryPoints: [join(__dirname, `${f}.ts`)],
      outfile: join(dir, `${f}.js`),
      bundle: true,
      platform: 'node',
      format: 'cjs',
      logLevel: 'silent'
    })
  /** Runs `hold` (a function body) on a watched main thread; what it printed and what was logged. */
  const watched = (name: string, hold: string): { out: string; log: string } => {
    const log = join(dir, `${name}.log`)
    writeFileSync(
      join(dir, `${name}.js`),
      `require('./stall-watch').startStallWatch(${JSON.stringify(join(dir, 'stall-watch-worker.js'))}, ${JSON.stringify(log)})
       function holdsTheThread() { ${hold} }
       setTimeout(() => { holdsTheThread(); setTimeout(() => { console.log('went on'); process.exit(0) }, 1200) }, 700)`
    )
    const out = execFileSync(process.execPath, [join(dir, `${name}.js`)], {
      env: { ...process.env, COVE_STALL_TRACE_MS: '400' },
      timeout: 25_000
    })
    return { out: String(out), log: existsSync(log) ? readFileSync(log, 'utf8') : '' }
  }

  it('writes the name of the function that holds the main thread, and lets it go on', () => {
    const r = watched('js', 'const end = Date.now() + 1500; while (Date.now() < end);')
    expect(r.out).toContain('went on')
    expect(r.log).toMatch(/stall-trace main~\d+ms.* in .*holdsTheThread js\.js:2/)
  }, 30_000)

  it('puts one long native call on record, marked as answered late', () => {
    // Longer than a look used to stay open (0.8 s). Main answers only once the call is over, so the
    // stack is of the code after it: the line has to say so rather than blame that code.
    const r = watched('native', "require('child_process').spawnSync('/bin/sleep', ['4'])")
    expect(r.out).toContain('went on')
    expect(r.log).toMatch(
      /stall-trace main~[4-9]\d{3}ms.* in .*native\.js:\d+ \[late \d{4}ms: a long native call, or the code after it\]/
    )
    expect(r.log.trim().split('\n')).toHaveLength(1)
  }, 30_000)
})
