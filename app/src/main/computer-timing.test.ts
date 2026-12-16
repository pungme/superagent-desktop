import { describe, expect, it } from 'vitest'
import {
  FULL_PAUSE_MS,
  RING_LEAD_FIRST_MS,
  RING_LEAD_FOLLOWING_MS,
  addPhase,
  changedShare,
  isPlainKey,
  keyPauseKind,
  median,
  pauseAfter,
  ringLead,
  settleFromChanges,
  stableFloor,
  settleScreen,
  timedStep,
  waitForFront
} from './computer-timing'

const frame = (v: number, n = 480 * 300): Uint8Array => new Uint8Array(n * 4).fill(v)
const withPatch = (base: Uint8Array, px: number, v: number): Uint8Array => {
  const out = base.slice()
  for (let i = 0; i < px; i++) out.fill(v, i * 4, i * 4 + 3)
  return out
}

/** A fake clock: sleeping moves time, nothing else does. */
function clock() {
  let t = 0
  return { now: () => t, sleep: async (ms: number) => void (t += ms) }
}

describe('changedShare', () => {
  it('sees a typed letter but not noise', () => {
    const a = frame(255)
    expect(changedShare(a, withPatch(a, 30, 0))).toBeGreaterThan(6 / 144000)
    expect(changedShare(a, frame(250))).toBe(0)
  })
  it('treats different sizes as a change', () => {
    expect(changedShare(frame(1, 10), frame(1, 20))).toBe(1)
  })
})

describe('settleScreen', () => {
  const base = frame(255)
  it('ends as soon as the display has moved and stopped, long before the old 450 ms', async () => {
    const c = clock()
    const frames = [withPatch(base, 500, 0), withPatch(base, 900, 0), withPatch(base, 900, 0)]
    let i = 0
    const r = await settleScreen(base, async () => frames[Math.min(i++, 2)], c)
    expect(r.how).toBe('stable')
    expect(r.ms).toBeLessThanOrEqual(160)
    expect(r.ms).toBeLessThan(450)
  })
  it('says unchanged when nothing moved, after the unchanged wait', async () => {
    const c = clock()
    const r = await settleScreen(base, async () => base.slice(), c)
    expect(r.how).toBe('unchanged')
    expect(r.ms).toBe(200)
  })
  it('stops at the cap when the display never stops moving', async () => {
    const c = clock()
    let n = 0
    const r = await settleScreen(base, async () => withPatch(base, 100 + 50 * n++, 0), c)
    expect(r.how).toBe('cap')
    expect(r.ms).toBeGreaterThanOrEqual(1500)
    expect(r.ms).toBeLessThan(1600)
  })
  it('falls back to a short wait when no picture can be taken', async () => {
    const c = clock()
    const none = await settleScreen(null, async () => base, c)
    expect(none).toMatchObject({ how: 'blind', ms: 200 })
    const c2 = clock()
    const dies = await settleScreen(base, async () => null, c2)
    expect(dies.how).toBe('blind')
  })
  it('waits for a slow app to move before calling it still', async () => {
    const c = clock()
    // Nothing for 120 ms (under the 200 ms unchanged wait), then it draws and settles.
    let t0 = 0
    const grab = async (): Promise<Uint8Array> => {
      t0 += 40
      return t0 < 120 ? base.slice() : withPatch(base, 800, 0)
    }
    const r = await settleScreen(base, grab, c)
    expect(r.how).toBe('stable')
  })
})

describe('settleFromChanges (live stream)', () => {
  it('ends a quiet gap after the last change: an app that answers in 30 ms is done in ~150 ms', async () => {
    const c = clock()
    const armed = 0
    // The app drew at 30 ms and 45 ms (a typed letter, its caret move).
    const changes = [30, 45]
    const last = (): number | null => changes.filter((x) => x <= c.now()).pop() ?? -1
    const r = await settleFromChanges(armed, last, c)
    expect(r.how).toBe('stable')
    expect(r.ms).toBeGreaterThanOrEqual(45 + 110)
    expect(r.ms).toBeLessThan(200)
  })
  it('a change from before the action does not count', async () => {
    const c = clock()
    const r = await settleFromChanges(100, () => 50, { ...c, now: () => 100 + c.now() })
    expect(r.how).toBe('unchanged')
    expect(r.ms).toBeGreaterThanOrEqual(200)
    expect(r.ms).toBeLessThan(230)
  })
  it('waits for a slow sheet (260 ms) instead of calling it unchanged at 200 ms… when it started drawing in time', async () => {
    const c = clock()
    // A sheet starts sliding in at 150 ms and finishes at 260 ms.
    const frames = [150, 180, 210, 240, 260]
    const last = (): number | null => frames.filter((x) => x <= c.now()).pop() ?? -1
    const r = await settleFromChanges(0, last, c)
    expect(r.how).toBe('stable')
    expect(r.ms).toBeGreaterThanOrEqual(260 + 110)
  })
  it('stops at the cap while something keeps moving', async () => {
    const c = clock()
    const r = await settleFromChanges(0, () => c.now(), c)
    expect(r.how).toBe('cap')
    expect(r.ms).toBeGreaterThanOrEqual(1500)
    expect(r.ms).toBeLessThan(1530)
  })
  it('says blind when the stream is gone', async () => {
    const c = clock()
    const r = await settleFromChanges(0, () => null, c)
    expect(r.how).toBe('blind')
  })
  it('cannot spin on a clock that does not move', async () => {
    const r = await settleFromChanges(0, () => 5, { now: () => 0, sleep: async () => {} })
    expect(r.how).toBe('cap')
  })
  it('a click is not done at its pressed look: the page drawn at 350 ms is waited for', async () => {
    const c = clock()
    // The button highlights at 10 ms; the page starts drawing at 240 ms and is done at 350 ms.
    const frames = [10, 240, 300, 350]
    const last = (): number | null => frames.filter((x) => x <= c.now()).pop() ?? -1
    const r = await settleFromChanges(0, last, { ...c, minMs: stableFloor('click') })
    expect(r.how).toBe('stable')
    expect(r.ms).toBeGreaterThanOrEqual(350 + 110)
    // Without the floor it would have ended at ~120 ms, before the page.
    const c2 = clock()
    const early = await settleFromChanges(0, () => [10].filter((x) => x <= c2.now()).pop() ?? -1, c2)
    expect(early.ms).toBeLessThan(150)
  })
  it('gives what can open a window a floor, and typing none', () => {
    expect(stableFloor('click')).toBe(250)
    expect(stableFloor('press')).toBe(250)
    expect(stableFloor('menu')).toBe(250)
    expect(stableFloor('chord')).toBe(250)
    expect(stableFloor('type')).toBe(0)
    expect(stableFloor('key')).toBe(0)
  })
})

describe('the ring lead', () => {
  it('is shorter when a ring was just up', () => {
    expect(ringLead(undefined, 10_000)).toBe(RING_LEAD_FIRST_MS)
    expect(ringLead(9_000, 10_000)).toBe(RING_LEAD_FOLLOWING_MS)
    expect(ringLead(1_000, 10_000)).toBe(RING_LEAD_FIRST_MS)
    expect(RING_LEAD_FIRST_MS).toBeLessThanOrEqual(250)
  })
})

describe('step timing', () => {
  it('adds up phases inside a step and ignores them outside', async () => {
    addPhase('settle', 5)
    const { result, timing } = await timedStep(async () => {
      addPhase('settle', 100)
      await Promise.resolve()
      addPhase('settle', 20.4)
      addPhase('capture', 33)
      return 7
    })
    expect(result).toBe(7)
    expect(timing.ms).toEqual({ settle: 120, capture: 33 })
    expect(timing.total).toBeGreaterThanOrEqual(0)
  })
  it('keeps two steps apart', async () => {
    const [a, b] = await Promise.all([
      timedStep(async () => (addPhase('act', 1), await new Promise((r) => setTimeout(r, 5)), 'a')),
      timedStep(async () => (addPhase('act', 9), 'b'))
    ])
    expect(a.timing.ms.act).toBe(1)
    expect(b.timing.ms.act).toBe(9)
  })
  it('takes medians', () => {
    expect(median([5, 1, 3])).toBe(3)
    expect(median([])).toBe(0)
  })
})

describe('how long an action is given to show', () => {
  it('keeps the full wait for anything that can open a window, sheet or menu', () => {
    for (const k of ['click', 'press', 'menu', 'chord'] as const) {
      expect(pauseAfter(k, false)).toBe(FULL_PAUSE_MS)
      expect(pauseAfter(k, true)).toBe(FULL_PAUSE_MS)
    }
  })
  it('gives text going into a field less, and less again inside a batch', () => {
    expect(pauseAfter('type', false)).toBeLessThan(FULL_PAUSE_MS)
    expect(pauseAfter('type', true)).toBeLessThan(pauseAfter('type', false))
    expect(pauseAfter('fill', true)).toBeLessThan(pauseAfter('fill', false))
    expect(pauseAfter('key', true)).toBeLessThan(pauseAfter('key', false))
  })
  it('tells a plain key from one that opens something', () => {
    for (const k of ['a', 'tab', 'shift+tab', 'shift+right', 'delete', 'left'])
      expect(keyPauseKind(k)).toBe('key')
    for (const k of ['cmd+s', 'ctrl+a', 'alt+tab', 'return', 'escape', 'space', 'cmd+shift+n', 'f5'])
      expect(keyPauseKind(k)).toBe('chord')
    expect(isPlainKey('shift+a')).toBe(true)
  })
})

describe('waiting for an opened app to be in front', () => {
  const clock = () => {
    let t = 0
    return { now: () => t, sleep: async (ms: number) => void (t += ms) }
  }
  it('is done a grace after it is seen, not 900 ms after it was asked for', async () => {
    const c = clock()
    let looks = 0
    const r = await waitForFront(async () => ++looks >= 2, c.sleep, c.now)
    expect(r.seen).toBe(true)
    expect(r.ms).toBeLessThan(900)
  })
  it('waits out a slow start, longer than the old fixed wait', async () => {
    const c = clock()
    const r = await waitForFront(async () => c.now() >= 1400, c.sleep, c.now)
    expect(r.seen).toBe(true)
    expect(r.ms).toBeGreaterThanOrEqual(1400)
  })
  it('falls back to the old wait when it is never seen, and a failing look is not a yes', async () => {
    const c = clock()
    const r = await waitForFront(
      async () => {
        throw new Error('lsappinfo failed')
      },
      c.sleep,
      c.now
    )
    expect(r.seen).toBe(false)
  })
  it('cannot spin on a clock that does not move', async () => {
    let looks = 0
    const r = await waitForFront(async () => (looks++, false), async () => undefined, () => 0)
    expect(r.seen).toBe(false)
    expect(looks).toBeLessThan(100)
  })
})
