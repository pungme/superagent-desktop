/**
 * Three agents want the one iPhone simulator; one holder is finished (2026-12-08: #201 and #109 held it,
 * #202 waited). Real SimOwners and the real handoff rules, with a fake clock and fake process facts.
 * Opt-in real names: SIM_HANDOFF_NAMES=<json from a data_copy clone>, SIM_HANDOFF_OUT=<file> writes what each side reads.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, writeFileSync, existsSync } from 'fs'
import { SimOwners } from './sim-owners'
import {
  handOff,
  holdLines,
  holderKind,
  type HandoffDeps,
  type Holder,
  type SimHold
} from '../shared/sim-handoff'

const IPHONE = 'AAAA1111-2222-4333-8444-555566667777'
type Row = { chatId: string; t: number; title: string; state: string; closed: number }
const names: Row[] =
  process.env.SIM_HANDOFF_NAMES && existsSync(process.env.SIM_HANDOFF_NAMES)
    ? JSON.parse(readFileSync(process.env.SIM_HANDOFF_NAMES, 'utf8'))
    : [
        { chatId: 'c-109', t: 109, title: 'Creators discovery', state: 'ready', closed: 0 },
        { chatId: 'c-201', t: 201, title: 'Build and launch', state: 'waiting', closed: 0 },
        { chatId: 'c-202', t: 202, title: 'Independent review', state: 'waiting', closed: 0 }
      ]
const by = (t: number): Row => names.find((n) => n.t === t)!
const label = (id: string): string => {
  const r = names.find((n) => n.chatId === id)!
  return `#${r.t} ${r.title}`
}

function setup() {
  const owners = new SimOwners()
  const working = new Set<string>()
  const testing = new Set<string>()
  const lines: Record<string, string[]> = {}
  let t = 1_000_000
  let tick: (ms: number) => void = () => undefined
  const holderOf = (asker: string): Holder | null => {
    const owner = owners.ownerOf(IPHONE, t)
    if (!owner || owner === asker) return null
    return {
      chatId: owner,
      name: label(owner),
      kind: holderKind({
        generating: working.has(owner),
        named: testing.has(IPHONE),
        gone: false,
        done: false
      })
    }
  }
  const ask = (asker: string, timeoutMs = 120_000) => {
    const deps: HandoffDeps = {
      holder: async () => holderOf(asker),
      takeOver: async () => {
        owners.forgetDevice(IPHONE)
      },
      waiting: (line) => {
        ;(lines[asker] ??= []).push(line)
      },
      finished: () => undefined,
      sleep: async (ms) => {
        t += ms
        tick(ms)
      },
      now: () => t,
      timeoutMs,
      pollMs: 2_000
    }
    return handOff('iPhone 17', deps).then((r) => {
      if (r.took) {
        owners.claim(asker, IPHONE, t)
        working.add(asker)
      }
      return r
    })
  }
  return {
    owners,
    working,
    testing,
    ask,
    lines,
    setTick: (f: (ms: number) => void) => (tick = f),
    time: () => t
  }
}

describe('three agents, one iPhone simulator', () => {
  it('a finished holder hands over at once; the next asker waits behind the one that works, then takes it', async () => {
    const w = setup()
    const [a109, a201, a202] = [by(109).chatId, by(201).chatId, by(202).chatId]
    w.owners.claim(a201, IPHONE, w.time()) // #201 holds it, its turn ended, nothing runs
    const start = w.time()

    // #202 asks: #201 is finished and runs nothing, so it has the device at once.
    const first = await w.ask(a202)
    expect(first.took).toBe(true)
    expect(first.took && first.waitedMs).toBe(0)
    expect(w.owners.ownerOf(IPHONE, w.time())).toBe(a202)

    // #109 asks while #202 works: queued, with #202's name; #202's turn ends 7 s later.
    w.setTick(() => {
      if (w.time() >= start + 7_000) w.working.delete(a202)
    })
    const second = await w.ask(a109)
    expect(second.took).toBe(true)
    expect(second.waitedMs).toBeGreaterThanOrEqual(7_000)
    expect(w.owners.ownerOf(IPHONE, w.time())).toBe(a109)
    expect(w.lines[a109][0]).toBe(`waiting for the iPhone simulator, held by ${label(a202)} (working)`)
    expect(w.lines[a202]).toBeUndefined() // #202 never queued

    // #201 asks again while #109 works: it queues, and is never given #109's device.
    const third = await w.ask(a201, 4_000)
    expect(third.took).toBe(false)
    expect(w.owners.ownerOf(IPHONE, w.time())).toBe(a109)

    if (process.env.SIM_HANDOFF_OUT) {
      const holds: SimHold[] = [
        { device: 'iPhone 17', holder: label(a201), kind: 'finished', booted: true, waiting: [label(a202), label(a109)] },
        { device: 'iPhone 17', holder: label(a202), kind: 'working', booted: true, waiting: [label(a109)] },
        { device: 'iPhone 17', holder: label(a109), kind: 'testing', booted: true, waiting: [label(a201)] }
      ]
      writeFileSync(
        process.env.SIM_HANDOFF_OUT,
        JSON.stringify({
          waiter: {
            queued: w.lines[a109][0],
            tookOver: first.took ? first.note : '',
            gaveUp: !third.took ? third.text : ''
          },
          conductor: holds.map((h) => holdLines([h])[0])
        })
      )
    }
  })

  it('a holder running a test is never taken from, even though its turn ended', async () => {
    const w = setup()
    const [a201, a202] = [by(201).chatId, by(202).chatId]
    w.owners.claim(a201, IPHONE, w.time())
    w.testing.add(IPHONE)
    const r = await w.ask(a202, 6_000)
    expect(r.took).toBe(false)
    expect(w.owners.ownerOf(IPHONE, w.time())).toBe(a201)
    expect(w.lines[a202][0]).toBe(`waiting for the iPhone simulator, held by ${label(a201)} (running a test)`)
  })
})
