/**
 * Heavy work on the Mac that Superagent's gate does not see, read from one `ps` listing (pure; main/
 * conductor-load.ts runs `ps` in the background and only while the Mac is loaded).
 *
 * Superagent's own agents are children of the app, so their builds are the gate's business and are
 * left out here. What is left: another app's xcodebuild or Xcode build, test runners started from a
 * terminal, booted simulators (an agent's of this project, another project's, or nobody's), and any
 * other app that eats several cores.
 */

import type { OutsideJob } from './conductor-load'

export interface Proc {
  pid: number
  ppid: number
  /** % of one core. */
  cpu: number
  args: string
}

/** `ps -axo pid=,ppid=,pcpu=,args=` → rows. */
export function parsePs(text: string): Proc[] {
  const out: Proc[] = []
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+(.*)$/)
    if (m) out.push({ pid: +m[1], ppid: +m[2], cpu: parseFloat(m[3]) || 0, args: m[4] })
  }
  return out
}

/** CPU (% of one core) macOS's crash reporter uses, from `ps -axo pcpu=,comm=` lines. */
export function crashReporterCpu(text: string): number {
  let sum = 0
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*([\d.]+)\s+(.*)$/)
    if (m && /(?:^|\/)ReportCrash(?:Service)?$/.test(m[2].trim())) sum += parseFloat(m[1]) || 0
  }
  return sum
}

/** The outermost `.app` an executable path is in: "/Applications/Xcode.app/…" → "Xcode". */
export function appOf(args: string): string | null {
  const m = args.match(/\/([^/]+)\.app\//)
  return m ? m[1] : null
}

const UDID = /\/Devices\/([0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12})\//i
const XCODE_TOOLS =
  /(?:^|\/)(?:xcodebuild|XCBBuildService|swift-frontend|swift-build|swiftc|clang(?:\+\+)?|ld|ibtool|actool|lldb-rpc-server)(?:\s|$)/
const RUNNER =
  /\b(?:vitest|jest|tsc|vue-tsc|playwright|webpack|esbuild|next build|vite build|gradle|cargo|rustc)\b/

/** How a booted simulator relates to the Conductor asking. */
export interface SimOwner {
  /** "#105" when an agent of this project holds it. */
  agent?: string
  /** Another project's chat holds it. */
  otherProject?: boolean
  name?: string
}

export interface ProcFindings {
  outside: OutsideJob[]
  /** Booted simulators an agent of this project holds: shown on that agent's line. */
  agentSims: { who: string; cpu: number }[]
}

/** Worth naming: more than this many % of one core. */
export const OUTSIDE_MIN_CPU = 80
/** Any other app is named only when it takes more than two cores. */
export const OTHER_APP_MIN_CPU = 200

/**
 * What eats the Mac outside Superagent's own tree. `selfPid` is the app's main process; `owner` says
 * whose a booted simulator is (by UDID).
 */
export function findHeavy(
  procs: Proc[],
  selfPid: number,
  owner: (udid: string) => SimOwner | null
): ProcFindings {
  const byPid = new Map(procs.map((p) => [p.pid, p]))
  const kids = new Map<number, Proc[]>()
  for (const p of procs) {
    const a = kids.get(p.ppid)
    if (a) a.push(p)
    else kids.set(p.ppid, [p])
  }
  const ours = new Set<number>()
  const mark = (pid: number): void => {
    const stack = [pid]
    while (stack.length) {
      const id = stack.pop()!
      if (ours.has(id)) continue
      ours.add(id)
      for (const k of kids.get(id) ?? []) stack.push(k.pid)
    }
  }
  if (selfPid > 0) mark(selfPid)
  // Superagent's other processes (helpers, GPU, windows) are its own, whoever launched them.
  for (const p of procs) if (/^superagent$/i.test(appOf(p.args) ?? '')) mark(p.pid)

  /** The app that started a process: its own .app, else the nearest ancestor's (Terminal, Xcode). */
  const launcher = (p: Proc): string | null => {
    let cur: Proc | undefined = p
    for (let i = 0; cur && i < 30; i++) {
      const a = appOf(cur.args)
      if (a) return a
      cur = byPid.get(cur.ppid)
    }
    return null
  }

  const treeCpu = (pid: number): number => {
    let s = 0
    const stack = [pid]
    const seen = new Set<number>()
    while (stack.length) {
      const id = stack.pop()!
      if (seen.has(id)) continue
      seen.add(id)
      s += byPid.get(id)?.cpu ?? 0
      for (const k of kids.get(id) ?? []) stack.push(k.pid)
    }
    return s
  }

  const outside: OutsideJob[] = []
  const agentSims: { who: string; cpu: number }[] = []
  const counted = new Set<number>()

  // Booted simulators: each launchd_sim and everything under it.
  for (const p of procs) {
    if (!/launchd_sim\b/.test(p.args)) continue
    const udid = p.args.match(UDID)?.[1]
    if (!udid) continue
    const cpu = treeCpu(p.pid)
    const stack = [p.pid]
    while (stack.length) {
      const id = stack.pop()!
      if (counted.has(id)) continue
      counted.add(id)
      for (const k of kids.get(id) ?? []) stack.push(k.pid)
    }
    const o = owner(udid.toUpperCase())
    if (o?.agent) {
      agentSims.push({ who: o.agent, cpu })
      continue
    }
    if (cpu < OUTSIDE_MIN_CPU) continue
    const name = o?.name ? `Simulator ${o.name}` : 'Simulator'
    outside.push({
      name: `${name} (${o?.otherProject ? 'another project' : 'not Superagent’s'})`,
      cpu
    })
  }

  // Xcode builds and terminal test runs, grouped by the app that started them.
  const groups = new Map<string, number>()
  const add = (key: string, cpu: number): void => {
    groups.set(key, (groups.get(key) ?? 0) + cpu)
  }
  const apps = new Map<string, number>()
  for (const p of procs) {
    if (ours.has(p.pid) || counted.has(p.pid)) continue
    if (XCODE_TOOLS.test(p.args)) {
      const from = launcher(p)
      // A compiler under an xcodebuild is part of that build: one job, not two.
      let what = 'Xcode build'
      for (let cur: Proc | undefined = p, i = 0; cur && i < 30; cur = byPid.get(cur.ppid), i++)
        if (/(?:^|\/)xcodebuild(?:\s|$)/.test(cur.args)) what = 'xcodebuild'
      add(from && from !== 'Xcode' ? `${what} (${from})` : what, p.cpu)
      continue
    }
    if (/\bnode\b|\/node\s/.test(p.args) && RUNNER.test(p.args)) {
      const tool = p.args.match(RUNNER)?.[0] ?? 'node'
      const from = launcher(p)
      add(from ? `${tool} (${from})` : tool, p.cpu)
      continue
    }
    const a = appOf(p.args)
    if (a) apps.set(a, (apps.get(a) ?? 0) + p.cpu)
  }
  for (const [k, cpu] of groups) if (cpu >= OUTSIDE_MIN_CPU) outside.push({ name: k, cpu })
  for (const [a, cpu] of apps)
    if (cpu >= OTHER_APP_MIN_CPU && a !== 'Simulator') outside.push({ name: a, cpu })
  outside.sort((x, y) => y.cpu - x.cpu)
  return { outside: outside.slice(0, 4), agentSims }
}
