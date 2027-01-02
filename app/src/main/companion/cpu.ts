import { cpus } from 'os'

/**
 * How busy the Mac is, for the phone's Live Activity: all cores together, 0 to 100, as the bars in Activity
 * Monitor add up. The kernel keeps the counters, so a look costs no process and far less than a millisecond.
 */
interface Ticks {
  busy: number
  total: number
}

/** The average of this long: one second says little about work that goes on for minutes. */
const SPAN_MS = 30_000
/** A longer silence (the Mac slept, no phone asked) is not averaged over. */
const GAP_MS = 20_000
/** The counters move in steps of 10 ms. */
const LEAST_MS = 300

export function readTicks(): Ticks {
  let busy = 0
  let total = 0
  for (const { times: t } of cpus()) {
    const used = t.user + t.nice + t.sys + t.irq
    busy += used
    total += used + t.idle
  }
  return { busy, total }
}

export class CpuMeter {
  private seen: (Ticks & { at: number })[] = []

  constructor(
    private read: () => Ticks = readTicks,
    private now: () => number = Date.now
  ) {}

  look(): void {
    const s = { at: this.now(), ...this.read() }
    const last = this.seen.at(-1)
    if (last && (s.at < last.at || s.at - last.at > GAP_MS || s.total < last.total)) this.seen = []
    this.seen.push(s)
    while (this.seen.length > 2 && s.at - this.seen[1].at >= SPAN_MS) this.seen.shift()
  }

  /** Up to this moment; undefined: nobody has looked for long enough. */
  percent(): number | undefined {
    this.look()
    const a = this.seen[0]
    const b = this.seen.at(-1)!
    if (b.at - a.at < LEAST_MS || b.total <= a.total) return undefined
    return Math.min(100, Math.max(0, Math.round((100 * (b.busy - a.busy)) / (b.total - a.total))))
  }

  /** The same for somebody who can wait a moment for the first one. */
  async fresh(): Promise<void> {
    if (this.percent() === undefined) await new Promise((r) => setTimeout(r, LEAST_MS + 50))
  }
}

export const macCpu = new CpuMeter()
