/**
 * An agent's process that has grown very large (2026-12-24: a Firestore emulator started by a test reached
 * 11 GB while the Mac was swapping, and nobody was told). It is never stopped while its agent works: the
 * agent and its Conductor hear the size and what started it. Pure; main/agent-reclaim.ts samples and sends.
 *
 * Sizes are the real memory (`top`'s MEM, the physical footprint): `ps` counts only what is not swapped or
 * compressed, 6.5 of those 11 GB.
 */
import { classify, isInfra, procKey, processName } from './agent-leftovers'
import type { ProcRow } from './agent-processes'
import { isEmulator } from './idle-sweep'

export const BIG_MB = 4096
/** Short of memory: said sooner. */
export const BIG_MB_PRESSURE = 2560
/** An Android emulator is a whole phone: 5-6 GB is its normal size. */
export const BIG_ANDROID_MB = 8192

/** `top -l 1 -o mem -n 60 -stats pid,mem` → pid → MB ("11G", "1529M+", "980K"). */
export function parseTopMem(text: string): Map<number, number> {
  const out = new Map<number, number>()
  for (const line of text.split('\n')) {
    const m = /^\s*(\d+)\*?\s+([\d.]+)([KMGT])?[+-]?\s*$/.exec(line)
    if (!m) continue
    const unit = { K: 1 / 1024, M: 1, G: 1024, T: 1024 * 1024 }[m[3] ?? ''] ?? 1 / (1024 * 1024)
    out.set(+m[1], Math.round(parseFloat(m[2]) * unit))
  }
  return out
}

/** The command as it was typed: without the shell and set-up an agent's CLI wraps it in. */
export function plainCommand(args: string): string {
  const inner =
    /\beval '((?:[^']|'\\'')*)'/.exec(args)?.[1]?.replace(/'\\''/g, "'") ??
    /\beval "((?:[^"\\]|\\.)*)"/.exec(args)?.[1] ??
    /^\S*(?:zsh|bash|sh)\s+-\w*c\s+([\s\S]+)$/.exec(args)?.[1] ??
    args
  const line = inner.replace(/\\012/g, ' ').replace(/\s+/g, ' ').trim()
  return line.length > 120 ? `${line.slice(0, 119)}…` : line
}

export interface BigProc {
  key: string
  pid: number
  chatId: string
  name: string
  mb: number
  startedBy: string
}

export class BigWatch {
  private started = new Map<string, string>()
  private told = new Map<string, number>()

  /**
   * The ones to tell about now. Said once per process, and again only when it has doubled since. What started
   * it is noted when it is first seen, because the shell that did is usually gone later.
   */
  update(input: {
    rows: ProcRow[]
    realMb: ReadonlyMap<number, number>
    ownerOf: (p: { pid: number; start: string }) => string | null
    pressure: boolean
  }): BigProc[] {
    const byPid = new Map(input.rows.map((r) => [r.pid, r]))
    const live = new Set(input.rows.map(procKey))
    for (const m of [this.started, this.told]) for (const k of [...m.keys()]) if (!live.has(k)) m.delete(k)
    const out: BigProc[] = []
    for (const r of input.rows) {
      const chatId = input.ownerOf(r)
      if (!chatId) continue
      const key = procKey(r)
      if (!this.started.has(key)) {
        let top = r
        for (let p = byPid.get(r.ppid), n = 0; p && n < 30; p = byPid.get(p.ppid), n++) {
          if (isInfra(p.args) || input.ownerOf(p) !== chatId) break
          top = p
        }
        this.started.set(key, plainCommand(top.args))
      }
      // A compiler is large for minutes and gone: not news.
      if (classify(r.args) === 'build') continue
      const mb = Math.max(input.realMb.get(r.pid) ?? 0, Math.round(r.rssKb / 1024))
      const line = isEmulator(r.args) ? BIG_ANDROID_MB : input.pressure ? BIG_MB_PRESSURE : BIG_MB
      if (mb < line || mb < 2 * (this.told.get(key) ?? 0)) continue
      this.told.set(key, mb)
      out.push({ key, pid: r.pid, chatId, name: processName(r.args), mb, startedBy: this.started.get(key)! })
    }
    return out
  }
}

const gb = (mb: number): string => `${(mb / 1024).toFixed(1)} GB`

export function bigToldAgent(p: BigProc): string {
  return `[Superagent] Your ${p.name} (pid ${p.pid}) now holds ${gb(p.mb)} of memory. It was started by: ${p.startedBy}. Superagent does not stop it while you work. If you are done with it, stop it now; if you still need it, restart it between runs so it starts small again.`
}

export function bigToldConductor(who: string, p: BigProc): string {
  return `[Superagent] ${who} runs a ${p.name} that holds ${gb(p.mb)} of memory (pid ${p.pid}, started by: ${p.startedBy}). The agent has been told. For your information: nothing to do unless it keeps growing.`
}
