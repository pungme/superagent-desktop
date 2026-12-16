import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { ScreenStream, frameUsable, type StreamFrame } from './screen-stream'

/** A stand-in helper: what the test writes to `out` is what it says; `cmds` is what it was told. */
function fakeHelper() {
  const out = new PassThrough()
  const cmds: string[] = []
  const stdin = new Writable({
    write(chunk, _enc, cb) {
      cmds.push(...String(chunk).split('\n').filter(Boolean))
      cb()
    }
  })
  const child = Object.assign(new EventEmitter(), {
    stdout: out,
    stdin,
    kill: () => {
      child.emit('exit', 0)
      return true
    }
  })
  const spawnFn = ((..._a: unknown[]) => child) as never
  const say = (o: unknown): void => void out.write(`${JSON.stringify(o)}\n`)
  return { out, cmds, child, spawnFn, say }
}

const tick = (): Promise<void> => new Promise((r) => setImmediate(r))
const bin = process.execPath // any file that exists

describe('ScreenStream', () => {
  it('starts, tracks the newest change and hands back a frame split across chunks', async () => {
    const h = fakeHelper()
    const s = new ScreenStream({ bin, displayId: 1, width: 2, height: 2, spawnFn: h.spawnFn })
    const started = s.start()
    h.say({ ev: 'ready', w: 2, h: 2 })
    expect(await started).toBe(true)
    expect(s.running).toBe(true)
    expect(s.lastChange()).toBe(-1)
    h.say({ ev: 'change', t: 1000.5, seq: 1, rect: [0, 0, 2, 2] })
    h.say({ ev: 'change', t: 900, seq: 2, rect: [0, 0, 1, 1] }) // older: ignored
    await tick()
    expect(s.lastChange()).toBe(1000.5)

    const p = s.snap()
    await tick()
    expect(h.cmds).toContain('snap')
    const px = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16])
    const head = `${JSON.stringify({ ev: 'frame', seq: 3, t: 1000, asOf: 1100, w: 2, h: 2, bytes: 16 })}\n`
    // Header and pixels arrive in awkward pieces, with the next event glued on.
    h.out.write(Buffer.concat([Buffer.from(head), px.subarray(0, 5)]))
    await tick()
    h.out.write(Buffer.concat([px.subarray(5), Buffer.from(`${JSON.stringify({ ev: 'change', t: 1200, seq: 4, rect: [0, 0, 2, 2] })}\n`)]))
    const f = (await p) as StreamFrame
    expect(f).toMatchObject({ seq: 3, t: 1000, asOf: 1100, width: 2, height: 2 })
    expect([...f.bgra]).toEqual([...px])
    expect(s.lastChange()).toBe(1200)
    s.stop()
    expect(s.running).toBe(false)
    expect(s.lastChange()).toBeNull()
  })

  it('is not running until the windows to leave out are confirmed out', async () => {
    const h = fakeHelper()
    const s = new ScreenStream({ bin, displayId: 1, width: 2, height: 2, exclude: [42], spawnFn: h.spawnFn })
    const started = s.start()
    h.say({ ev: 'ready', w: 2, h: 2 })
    expect(await started).toBe(true)
    expect(h.cmds).toContain('exclude 1 42')
    expect(s.running).toBe(false)
    expect(await s.snap()).toBeNull()
    // An answer without the request's number (or to an older one) is not enough.
    h.say({ ev: 'excluded' })
    await tick()
    expect(s.running).toBe(false)
    h.say({ ev: 'excluded', gen: 1 })
    await tick()
    expect(s.running).toBe(true)
    // A new dot window: not trusted again until confirmed.
    s.exclude([43])
    expect(s.running).toBe(false)
    expect(h.cmds).toContain('exclude 2 43')
    s.exclude([])
    expect(h.cmds).toContain('exclude 3 -')
    // The reply to request 2 arriving late does not confirm request 3.
    h.say({ ev: 'excluded', gen: 2 })
    await tick()
    expect(s.running).toBe(false)
    expect(s.stuck(5000, Date.now() + 6000)).toBe(true)
    h.say({ ev: 'excluded', gen: 3 })
    await tick()
    expect(s.running).toBe(true)
    expect(s.stuck(5000, Date.now() + 6000)).toBe(false)
  })

  it('names more of Superagent\'s processes to the helper, now and after a start', async () => {
    const h = fakeHelper()
    const s = new ScreenStream({ bin, displayId: 1, width: 2, height: 2, spawnFn: h.spawnFn })
    s.own([77])
    const started = s.start()
    h.say({ ev: 'ready', w: 2, h: 2 })
    expect(await started).toBe(true)
    expect(h.cmds).toContain('own 77')
    s.own([77, 78])
    expect(h.cmds).toContain('own 77,78')
  })

  it('settles its start at once when stopped while starting', async () => {
    const h = fakeHelper()
    const s = new ScreenStream({ bin, displayId: 1, width: 2, height: 2, spawnFn: h.spawnFn })
    const started = s.start()
    s.stop()
    const t = Date.now()
    expect(await started).toBe(false)
    expect(Date.now() - t).toBeLessThan(500)
  })

  it('says why it could not start, and is never running then', async () => {
    const missing = new ScreenStream({ bin: '/nope/screenstream', displayId: 1, width: 2, height: 2 })
    expect(await missing.start()).toBe(false)
    expect(missing.why).toBe('missing')

    const h = fakeHelper()
    const refused = new ScreenStream({ bin, displayId: 1, width: 2, height: 2, spawnFn: h.spawnFn })
    const started = refused.start()
    h.say({ ev: 'error', why: 'this helper only runs when Superagent itself starts it' })
    expect(await started).toBe(false)
    expect(refused.why).toMatch(/only runs when Superagent/)
    expect(refused.running).toBe(false)
  })

  it('a snap with no answer gives up, and the helper dying answers waiting snaps', async () => {
    const h = fakeHelper()
    const s = new ScreenStream({ bin, displayId: 1, width: 2, height: 2, spawnFn: h.spawnFn })
    const started = s.start()
    h.say({ ev: 'ready', w: 2, h: 2 })
    await started
    expect(await s.snap(20)).toBeNull()
    const p = s.snap(5000)
    h.child.emit('exit', 1)
    expect(await p).toBeNull()
    expect(s.running).toBe(false)
  })

  it('passes the moment a look needs, and leaves out changes the filter ignores', async () => {
    const h = fakeHelper()
    const s = new ScreenStream({ bin, displayId: 1, width: 2, height: 2, spawnFn: h.spawnFn })
    s.ignore = (r) => r[0] >= 100 // "Superagent's own window" on the right
    const started = s.start()
    h.say({ ev: 'ready', w: 2, h: 2 })
    await started
    h.say({ ev: 'change', t: 500, seq: 1, rect: [120, 0, 50, 50] })
    await tick()
    expect(s.lastChange()).toBe(-1)
    h.say({ ev: 'change', t: 600, seq: 2, rect: [10, 0, 50, 50] })
    await tick()
    expect(s.lastChange()).toBe(600)
    // Several rectangles in one frame: ignored only when every one is.
    h.say({ ev: 'change', t: 700, seq: 3, rects: [[120, 0, 5, 5], [130, 0, 5, 5]] })
    await tick()
    expect(s.lastChange()).toBe(600)
    h.say({ ev: 'change', t: 800, seq: 4, rects: [[120, 0, 5, 5], [10, 10, 5, 5]] })
    await tick()
    expect(s.lastChange()).toBe(800)
    void s.snap(10, 1234.5)
    await tick()
    expect(h.cmds).toContain('snap 1234.5')
  })

  it('a frame of the wrong size is refused', async () => {
    const h = fakeHelper()
    const s = new ScreenStream({ bin, displayId: 1, width: 2, height: 2, spawnFn: h.spawnFn })
    const started = s.start()
    h.say({ ev: 'ready', w: 2, h: 2 })
    await started
    const p = s.snap()
    h.out.write(`${JSON.stringify({ ev: 'frame', seq: 1, t: 1, asOf: 1, w: 2, h: 2, bytes: 4 })}\n`)
    h.out.write(Buffer.alloc(4))
    expect(await p).toBeNull()
  })
})

describe('frameUsable', () => {
  const f: StreamFrame = { seq: 1, t: 900, asOf: 1000, width: 4, height: 2, bgra: Buffer.alloc(32) }
  it('needs the frame to stand for a moment after the windows were listed', () => {
    expect(frameUsable(f, 1000, { width: 4, height: 2 })).toBe(true)
    expect(frameUsable(f, 1001, { width: 4, height: 2 })).toBe(false)
  })
  it('needs the size the look asked for', () => {
    expect(frameUsable(f, 0, { width: 4, height: 3 })).toBe(false)
    expect(frameUsable(null, 0, { width: 4, height: 2 })).toBe(false)
  })
})
