import { EventEmitter } from 'events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * A relay that is closed for the day (code 4413) is left alone until it can be open again. A stand-in
 * socket plays the relay: nothing here reaches a network.
 */
const h = vi.hoisted(() => ({ sockets: [] as unknown[], full: true }))

vi.mock('ws', async () => {
  const { EventEmitter: Emitter } = await import('events')
  return {
    default: class extends Emitter {
      static OPEN = 1
      readyState = 1
      bufferedAmount = 0
      constructor() {
        super()
        h.sockets.push(this)
        // The challenge, then what the relay answers a signature: refused with 4413, or 'ok'.
        setTimeout(() => this.emit('message', '{"t":"challenge","nonce":"AAAA"}'), 0)
      }
      send(raw: string): void {
        const { t } = JSON.parse(raw) as { t: string }
        // The relay answers the keepalive; a silent one is hung up on after a minute (relay-client.ts).
        if (t === 'ping')
          setTimeout(() => this.readyState === 1 && this.emit('message', '{"t":"pong"}'), 0)
        if (t !== 'auth') return
        if (h.full) this.end(4413, 'daily budget used up; back tomorrow (UTC)')
        else this.emit('message', '{"t":"ok"}')
      }
      end(code: number, why = ''): void {
        this.readyState = 3
        this.emit('close', code, Buffer.from(why))
      }
      ping(): void {
        // the stand-in never answers one
      }
      close(): void {
        this.readyState = 3
      }
      terminate(): void {
        this.end(1006)
      }
    }
  }
})
vi.mock('./identity', () => ({ machineId: () => 'ab'.repeat(32), signNonce: () => 'sig' }))
vi.mock('./conn-log', () => ({ connLog: () => undefined }))
vi.mock('./suspend-watch', () => ({ watchForSuspend: () => () => undefined }))

const { RelayClient } = await import('./relay-client')

const MIN = 60_000
const at = (iso: string): number => Date.parse(iso)
let relay: InstanceType<typeof RelayClient>
const tries = (): number => h.sockets.length
const pass = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)

async function begin(iso: string): Promise<void> {
  vi.setSystemTime(at(iso))
  h.sockets.length = 0
  h.full = true
  relay = new RelayClient()
  relay.start('ws://relay.invalid')
  await pass(10)
  expect(tries()).toBe(1)
}
beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  relay.stop()
  vi.useRealTimers()
})

describe('the relay is closed for the day', () => {
  it('is asked about twice an hour, not twice a minute, and the reason is kept', async () => {
    await begin('2026-12-25T10:00:00Z')
    await pass(6 * 60 * MIN)
    expect(tries()).toBeLessThanOrEqual(15)
    expect(relay.state).toBe('reconnecting')
    expect(relay.lastError).toContain('back tomorrow')
  })

  it('is tried again right after midnight UTC, and is itself again from then on', async () => {
    await begin('2026-12-25T23:50:00Z')
    await pass(9 * MIN)
    expect(tries()).toBe(1)
    h.full = false
    await pass(2.5 * MIN)
    expect(relay.state).toBe('connected')
    // An ordinary drop is redialled in seconds, as always.
    ;(h.sockets.at(-1) as EventEmitter).emit('close', 1006, Buffer.from(''))
    expect(relay.state).toBe('reconnecting')
    await pass(2_000)
    expect(relay.state).toBe('connected')
  })

  it('a clock ahead of the relay costs half an hour, not another day', async () => {
    await begin('2026-12-26T00:00:30Z') // still the 25th for the relay
    await pass(5 * MIN)
    h.full = false
    await pass(30 * MIN)
    expect(relay.state).toBe('connected')
  })

  it('waking or unlocking the Mac does not try early, but does once the time has come', async () => {
    await begin('2026-12-25T10:00:00Z')
    for (let i = 0; i < 20; i++) {
      relay.kick()
      await pass(1_000)
    }
    expect(tries()).toBe(1)
    // Asleep over midnight: the clock moved, the timer did not.
    vi.setSystemTime(at('2026-12-26T06:00:00Z'))
    h.full = false
    relay.kick()
    await pass(10)
    expect(relay.state).toBe('connected')
  })

  it('Reconnect in Settings tries at once', async () => {
    await begin('2026-12-25T10:00:00Z')
    h.full = false
    relay.kick(true)
    await pass(10)
    expect(relay.state).toBe('connected')
  })

  it('a plan being bought is noticed within about a minute', async () => {
    await begin('2026-12-25T10:00:00Z')
    relay.planMayChange()
    await pass(5 * MIN + 1_000)
    expect(tries()).toBe(6)
    h.full = false
    await pass(1.1 * MIN)
    expect(relay.state).toBe('connected')
  })
})
