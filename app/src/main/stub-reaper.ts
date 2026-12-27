import { execFile } from 'child_process'

/**
 * Orphaned stand-in agents from test runs. An e2e that stubs the agents (`fake/claude`, written into
 * a temp folder) and dies before its app quits leaves each stub running for ever, re-parented to
 * launchd, with its working folder inside a real project's worktree. 2026-12-22: 516 of them (2.4 GB
 * of memory, up to 6 days old) sat in opencrew's worktrees, and the folder cleanup skipped ~140 clean
 * worktrees (77 GB) because "a process works in it".
 *
 * Only a process that is ALL of these is one: its parent is gone (ppid 1), it has run at least an
 * hour, and it is `node <temp folder>/…/claude|codex|agy` (a stub script the e2e wrote into a temp
 * folder: `fake/`, `cove-todos-…`, `cove-mic-fake-…`). A real agent's CLI is never run from a temp
 * folder (it is ~/.local/bin/claude, an npm install, Homebrew).
 */

export const STUB_MIN_AGE_S = 3600

export interface PsRow {
  pid: number
  ppid: number
  ageS: number
  command: string
}

const TEMP = /^(?:\/private)?\/tmp\/|^(?:\/private)?\/var\/folders\//
const STUB = /^\S*\/node\s+(\S+)\/(claude|codex|agy)(?:\s|$)/

export function isOrphanStub(r: PsRow): boolean {
  if (r.ppid !== 1 || r.ageS < STUB_MIN_AGE_S) return false
  const m = STUB.exec(r.command)
  if (!m) return false
  return TEMP.test(m[1])
}

/** `ps -axo pid=,ppid=,etime=,command=` etime ("[[dd-]hh:]mm:ss") in seconds. */
export function etimeSeconds(t: string): number {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(t.trim())
  if (!m) return 0
  return Number(m[1] ?? 0) * 86400 + Number(m[2] ?? 0) * 3600 + Number(m[3]) * 60 + Number(m[4])
}

export function parsePs(out: string): PsRow[] {
  const rows: PsRow[] = []
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line)
    if (!m) continue
    rows.push({ pid: Number(m[1]), ppid: Number(m[2]), ageS: etimeSeconds(m[3]), command: m[4] })
  }
  return rows
}

/** Ends every orphaned stub agent (SIGTERM). Returns how many. Never throws. */
export function reapOrphanStubs(log?: (line: string) => void): Promise<number> {
  if (process.platform === 'win32') return Promise.resolve(0)
  return new Promise((resolve) =>
    execFile(
      '/bin/ps',
      ['-axo', 'pid=,ppid=,etime=,command='],
      { timeout: 15_000, maxBuffer: 16 * 1024 * 1024 },
      (err, out) => {
        if (err) return resolve(0)
        let n = 0
        for (const r of parsePs(String(out))) {
          if (!isOrphanStub(r) || r.pid === process.pid) continue
          try {
            process.kill(r.pid, 'SIGTERM')
            n++
          } catch {
            // gone already, or not ours
          }
        }
        if (n) log?.(`ended ${n} orphaned stub agent process(es) left by test runs`)
        resolve(n)
      }
    )
  )
}
