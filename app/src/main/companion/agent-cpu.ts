import { execFile } from 'child_process'
import { cpus } from 'os'

/**
 * How much of the Mac each agent's own processes use, for the phone: percent of all cores together, the scale of
 * cpu.ts, so the agents add up towards the Mac's number and the rest is everything else that runs on it.
 *
 * An agent's processes are its own one and whatever is under it, also after the one in between has ended. Of each the
 * CPU time it used between two looks is counted, not the percent `ps` gives, which is an average of its own kind.
 * Too low, never too high: what begins and ends between two looks is not seen.
 */
export interface CpuProc {
  pid: number
  ppid: number
  /** Cumulative CPU seconds. */
  sec: number
  start: string
}

const SPAN_MS = 30_000
/** Looked at every five seconds while it is wanted. After a longer silence nothing is averaged over it. */
const GAP_MS = 20_000
const LEAST_MS = 900
/** One `ps` is about 40 ms of one core. */
const EVERY_MS = 4_000

export function parseCpuProcs(text: string): CpuProc[] {
  const out: CpuProc[] = []
  for (const line of text.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(?:(\d+)-)?([\d:.]+)\s+(.+?)\s*$/.exec(line)
    if (!m) continue
    const clock = m[4].split(':').reduce((s, x) => s * 60 + Number(x), 0)
    if (Number.isFinite(clock)) out.push({ pid: +m[1], ppid: +m[2], sec: clock + Number(m[3] ?? 0) * 86400, start: m[5] })
  }
  return out
}

/** Null: it could not be read. */
function readProcs(): Promise<CpuProc[] | null> {
  return new Promise((resolve) =>
    execFile(
      '/bin/ps',
      ['-axo', 'pid=,ppid=,cputime=,lstart='],
      { maxBuffer: 16 * 1024 * 1024, timeout: 5000, env: { ...process.env, LC_ALL: 'C' } },
      (e, out) => resolve(e ? null : parseCpuProcs(String(out)))
    )
  )
}

const key = (p: CpuProc): string => `${p.pid} ${p.start}`

export class AgentCpu {
  private seen: { at: number; used: Map<string, number> }[] = []
  private before = new Map<string, number>()
  /** Whose each process is. Kept when its parent ends and it is handed to launchd. */
  private owner = new Map<string, string>()
  private looking: Promise<void> | undefined

  constructor(
    /** The agents' own processes, by chat. */
    private roots: () => Map<string, number[]>,
    private read: () => Promise<CpuProc[] | null> = readProcs,
    private now: () => number = Date.now,
    private cores = cpus().length
  ) {}

  look(): Promise<void> {
    const last = this.seen.at(-1)
    const quiet = last ? this.now() - last.at : Infinity
    if (quiet >= 0 && quiet < EVERY_MS) return this.looking ?? Promise.resolve()
    return this.sample()
  }

  private sample(): Promise<void> {
    return (this.looking ??= this.take().finally(() => (this.looking = undefined)))
  }

  private reset(): void {
    this.seen = []
    this.before.clear()
    this.owner.clear()
  }

  private async take(): Promise<void> {
    const roots = this.roots()
    if (![...roots.values()].some((p) => p.length)) return this.reset()
    const procs = await this.read().catch(() => null)
    if (!procs?.length) return
    const at = this.now()
    const last = this.seen.at(-1)
    if (last && (at < last.at || at - last.at > GAP_MS)) this.reset()

    const byPid = new Map(procs.map((p) => [p.pid, p]))
    const rootOf = new Map<number, string>()
    const shared = new Set<string>()
    for (const [chat, pids] of roots)
      for (const pid of pids) {
        const other = rootOf.get(pid)
        // One process for two agents: nobody can say whose work it does.
        if (other !== undefined && other !== chat) shared.add(other).add(chat)
        else rootOf.set(pid, chat)
      }
    const of = (p: CpuProc): string | undefined => {
      let q: CpuProc | undefined = p
      for (let i = 0; q && i < 64; i++, q = byPid.get(q.ppid)) {
        const chat = rootOf.get(q.pid) ?? this.owner.get(key(q))
        if (chat !== undefined) return chat
      }
      return undefined
    }
    const owner = new Map<string, string>()
    const before = new Map<string, number>()
    const first = !this.seen.length
    const used = new Map<string, number>()
    for (const [chat, pids] of roots)
      if (!shared.has(chat) && pids.length && pids.every((pid) => byPid.has(pid))) used.set(chat, this.seen.at(-1)?.used.get(chat) ?? 0)
    for (const p of procs) {
      const k = key(p)
      before.set(k, p.sec)
      const chat = of(p)
      if (chat === undefined) continue
      owner.set(k, chat)
      if (first || !used.has(chat)) continue
      // Not there at the last look: it began since, so all it used is from since.
      used.set(chat, used.get(chat)! + Math.max(0, p.sec - (this.before.get(k) ?? 0)))
    }
    this.owner = owner
    this.before = before
    this.seen.push({ at, used })
    while (this.seen.length > 2 && at - this.seen[1].at >= SPAN_MS) this.seen.shift()
  }

  /** In percent of the whole Mac, to one decimal; undefined: it cannot be told (now). */
  percent(chat: string): number | undefined {
    const b = this.seen.at(-1)
    const quiet = b ? this.now() - b.at : Infinity
    if (!b || quiet < 0 || quiet > GAP_MS || !b.used.has(chat)) return undefined
    // Since it was there without a break.
    let a = b
    for (let i = this.seen.length - 2; i >= 0 && this.seen[i].used.has(chat); i--) a = this.seen[i]
    if (b.at - a.at < LEAST_MS) return undefined
    const sec = b.used.get(chat)! - a.used.get(chat)!
    const share = (100 * sec) / (((b.at - a.at) / 1000) * this.cores)
    return Math.min(100, Math.max(0, Math.round(share * 10) / 10))
  }

  /** The same for somebody who can wait a moment for the first one. */
  async fresh(): Promise<void> {
    await this.look()
    if (this.seen.length !== 1) return
    await new Promise((r) => setTimeout(r, LEAST_MS + 100))
    await this.sample()
  }
}
