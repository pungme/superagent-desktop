import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PACE, RelayPacer } from './relay-pacer'

/** The relay's allowance as superagent-relay/src/core.ts `charge()` counts it: over it, gone. */
class Allowance {
  msgs = 200
  bytes = 2_000_000
  at = Date.now()
  got: string[] = []
  lost = 0
  take(text: string): boolean {
    const s = (Date.now() - this.at) / 1000
    this.at = Date.now()
    this.msgs = Math.min(200, this.msgs + s * 100)
    this.bytes = Math.min(2_000_000, this.bytes + s * 2_000_000)
    const size = Buffer.byteLength(text)
    if (this.msgs < 1 || this.bytes < size) {
      this.lost++
      return false
    }
    this.msgs -= 1
    this.bytes -= size
    if (!text.includes('"ping"')) this.got.push(text)
    return true
  }
}

/** A pacer whose frames reach the relay `lag` later, and never during a stall. */
function wire(lag = 40): {
  relay: Allowance
  pacer: RelayPacer
  written: () => number
  stall: (ms: number) => void
} {
  const relay = new Allowance()
  let until = 0
  let written = 0
  const pacer: RelayPacer = new RelayPacer((text) => {
    written++
    const at = Math.max(Date.now() + lag, until)
    setTimeout(() => {
      if (relay.take(text) && text.includes('"ping"')) setTimeout(() => pacer.pong(), lag)
    }, at - Date.now())
  })
  return { relay, pacer, written: () => written, stall: (ms) => void (until = Date.now() + ms) }
}

describe('what the Mac sends the relay', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it('1,200 events at once all arrive, in order', async () => {
    const { relay, pacer } = wire()
    const sent = Array.from({ length: 1200 }, (_, i) => `event ${i}`)
    for (const s of sent) pacer.send('c1', s)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(relay.lost).toBe(0)
    expect(relay.got).toEqual(sent)
    expect(pacer.queued).toBe(0)
    expect(pacer.queuedBytes).toBe(0)
  })

  it('the same 1,200 written as they come lose a thousand (the relay alone)', () => {
    const relay = new Allowance()
    for (let i = 0; i < 1200; i++) relay.take(`event ${i}`)
    expect(relay.got).toHaveLength(200)
  })

  it('30 frames of 100 kB all arrive', async () => {
    const { relay, pacer } = wire()
    for (let i = 0; i < 30; i++) pacer.send('c1', String(i).padEnd(100_000, 'x'))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(relay.lost).toBe(0)
    expect(relay.got).toHaveLength(30)
  })

  it('a frame bigger than the Mac’s own burst still goes, alone', async () => {
    const { relay, pacer } = wire()
    pacer.send('c1', 'small')
    pacer.send('c1', 'x'.repeat(1_900_000))
    pacer.send('c1', 'after')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(relay.lost).toBe(0)
    expect(relay.got.map((g) => g.length)).toEqual([5, 1_900_000, 5])
  })

  it('what is written during a network stall reaches the relay together, and still fits', async () => {
    for (const ms of [2000, 5000, 20_000]) {
      const { relay, pacer, stall } = wire()
      for (let i = 0; i < 1200; i++) pacer.send('c1', `event ${i}`)
      await vi.advanceTimersByTimeAsync(1500)
      stall(ms)
      await vi.advanceTimersByTimeAsync(ms + 20_000)
      expect({ ms, lost: relay.lost, got: relay.got.length }).toEqual({ ms, lost: 0, got: 1200 })
    }
  })

  it('leaves room for the phones: 15 a second of theirs get through beside a long catch-up', async () => {
    const { relay, pacer } = wire()
    for (let i = 0; i < 1200; i++) pacer.send('c1', `event ${i}`)
    let phone = 0
    for (let i = 0; i < 150; i++) {
      await vi.advanceTimersByTimeAsync(66)
      if (relay.take('from the phone')) phone++
    }
    expect(phone).toBe(150)
    expect(relay.lost).toBe(0)
  })

  it('a ping that is never answered does not stop it for good', async () => {
    const got: string[] = []
    let answer = false
    const pacer: RelayPacer = new RelayPacer((t) => {
      if (!t.includes('"ping"')) got.push(t)
      else if (answer) setTimeout(() => pacer.pong(), 10)
    })
    for (let i = 0; i < 300; i++) pacer.send('c1', `${i}`)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(got.length).toBeLessThanOrEqual(PACE.framesInFlight)
    answer = true
    // Slowly at first: which ping an answer belongs to is only sure once the lost ones are given up.
    await vi.advanceTimersByTimeAsync(PACE.pingLostMs)
    expect(got).toHaveLength(300)
  })

  it('long stalls again and again: late answers are not taken for newer ones', async () => {
    const runs: { seed: number; lost: number; got: number }[] = []
    for (let seed = 1; seed <= 40; seed++) {
      let x = seed * 7919
      const rnd = (): number => (x = (x * 48271) % 2147483647) / 2147483647
      const relay = new Allowance()
      let [up, down, upAt, downAt] = [0, 0, 0, 0]
      const pacer: RelayPacer = new RelayPacer((text) => {
        if (rnd() < 0.01) up = Date.now() + 3000 + rnd() * 17_000
        upAt = Math.max(upAt, up, Date.now() + 40)
        setTimeout(() => {
          if (!relay.take(text) || !text.includes('"ping"')) return
          if (rnd() < 0.01) down = Date.now() + 3000 + rnd() * 17_000
          downAt = Math.max(downAt, down, Date.now() + 40)
          setTimeout(() => pacer.pong(), downAt - Date.now())
        }, upAt - Date.now())
      })
      for (let i = 0; i < 1200; i++) pacer.send('c1', `event ${i}`)
      await vi.advanceTimersByTimeAsync(600_000)
      if (relay.lost || relay.got.length !== 1200)
        runs.push({ seed, lost: relay.lost, got: relay.got.length })
    }
    expect(runs).toEqual([])
  })

  it('a light talk goes out at once, with nothing added', async () => {
    const { relay, pacer, written } = wire()
    for (let i = 0; i < 20; i++) pacer.send('c1', `${i}`)
    expect(written()).toBe(20)
    await vi.advanceTimersByTimeAsync(100)
    expect(relay.got).toHaveLength(20)
  })

  it('a phone that left takes its waiting frames with it, nobody else’s; a push goes first', async () => {
    const { relay, pacer } = wire()
    for (let i = 0; i < 150; i++) pacer.send(i % 2 ? 'c1' : 'c2', i % 2 ? 'one' : 'two')
    pacer.send(null, 'push', true)
    pacer.drop('c1')
    await vi.advanceTimersByTimeAsync(5000)
    expect(relay.got.filter((g) => g === 'two')).toHaveLength(75)
    expect(relay.got.filter((g) => g === 'one').length).toBeLessThan(75)
    expect(relay.got.indexOf('push')).toBeLessThan(65)
  })

  it('a new link does not start with a fresh allowance: the relay remembers the last one', async () => {
    const { relay, pacer } = wire()
    for (let link = 0; link < 4; link++) {
      for (let i = 0; i < 300; i++) pacer.send('c1', `${link}`)
      await vi.advanceTimersByTimeAsync(200)
      pacer.reset()
    }
    await vi.advanceTimersByTimeAsync(5000)
    expect(relay.lost).toBe(0)
  })
})
