import type { HeavyKind } from './heavy-jobs'
import { LOAD_POLICY } from './load-policy'

/**
 * Heavy work under an agent that the gate never saw start (2026-12-01: a `node render.mjs` landing-video
 * render ran headless Chrome + ffmpeg at ~600% CPU, an Xcode build ran inside a script, and neither held
 * a slot, so the popover's "2 slots" limited nothing). Pure: one `ps` and each agent's root pids in, the
 * kinds of heavy work each agent's process tree is doing out. Only a kind whose processes together use
 * LOAD_POLICY.untrackedCpu (% of one core) counts: a test runner idling between files does not.
 */

export interface PsRow {
  pid: number
  ppid: number
  cpu: number
  args: string
}

const XCODE =
  /(?:^|\/)(?:xcodebuild|XCBBuildService|SWBBuildService|swift-frontend|swift-build|swift-test|swift-run|swiftpm-testing-helper|swiftc|clang(?:\+\+)?|ld|ibtool|actool)(?:\s|$)/
const E2E =
  /node_modules\/electron\/dist\/|Electron Helper|ms-playwright|chrome-headless-shell|headless_shell|\bplaywright\b|\bcypress\b|--headless\b/
const TEST = /\b(?:vitest|jest|pytest|mocha)\b/
const BUILD =
  /(?:^|\/)(?:ffmpeg|webpack|esbuild|rollup|rustc|cargo|gradle|java|go|electron-builder)(?:\s|$)|\bvite build\b|\belectron-vite build\b|\bnext build\b|\bdocker build\b/

/** The kind of heavy work one process is part of, or null. */
export function processKind(args: string): HeavyKind | null {
  if (/SuperAgent\.app\//.test(args)) return null
  if (XCODE.test(args)) return 'xcode'
  if (E2E.test(args)) return 'e2e'
  if (TEST.test(args)) return 'test'
  if (BUILD.test(args)) return 'build'
  return null
}

/**
 * For each agent (its root pids: the CLI process), the heavy kinds running in its tree with their CPU
 * summed. `skip`: agents that already hold a slot (their gated job covers what runs under them).
 */
export function untrackedHeavy(
  rows: PsRow[],
  roots: Map<string, number[]>,
  skip: Set<string> = new Set(),
  minCpu: number = LOAD_POLICY.untrackedCpu
): { chatId: string; kind: HeavyKind; cpu: number }[] {
  const kids = new Map<number, PsRow[]>()
  for (const r of rows) {
    const a = kids.get(r.ppid)
    if (a) a.push(r)
    else kids.set(r.ppid, [r])
  }
  const out: { chatId: string; kind: HeavyKind; cpu: number }[] = []
  for (const [chatId, pids] of roots) {
    if (skip.has(chatId) || !pids.length) continue
    const sum = new Map<HeavyKind, number>()
    const seen = new Set<number>(pids)
    const stack = pids.flatMap((p) => kids.get(p) ?? [])
    while (stack.length) {
      const r = stack.pop()!
      if (seen.has(r.pid)) continue
      seen.add(r.pid)
      const k = processKind(r.args)
      if (k) sum.set(k, (sum.get(k) ?? 0) + r.cpu)
      for (const c of kids.get(r.pid) ?? []) stack.push(c)
    }
    for (const [kind, cpu] of sum) if (cpu >= minCpu) out.push({ chatId, kind, cpu: Math.round(cpu) })
  }
  return out
}
