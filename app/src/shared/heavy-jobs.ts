/**
 * The heavy-job gate's rules, pure (main/heavy-gate.ts keeps the queue).
 *
 * Eight agents each running a build or a test suite at once took a Mac's load average to 238. A heavy
 * command (a type check, a build, a test suite, an e2e run, an install, xcodebuild) waits for one of a
 * few shared slots before it runs; everything else runs at once (a typecheck and a run of named test
 * files too). Fewer slots while the Mac is already busy. The numbers are in load-policy.ts.
 */

import { shellParts } from './shell-parts'
import { AGENT_LIMITS, defaultSlots, overBusyLine, parseCeiling, slotsFor, slotsUnderLoad } from './load-policy'

export type HeavyKind = 'typecheck' | 'build' | 'test' | 'e2e' | 'install' | 'xcode'

const PM = new Set(['npm', 'pnpm', 'yarn', 'bun'])
const TEST_FILE = /(?:\.(?:test|spec)\.[cm]?[jt]sx?|(?:^|\/)test_\w+\.py|_test\.py)$/

/** The tool a part runs: `npx vitest run` → ['vitest', 'run'], `pnpm exec tsc` → ['tsc']. */
function toolWords(words: string[]): string[] {
  let w = words.map((x) => x.replace(/^.*\/node_modules\/\.bin\//, ''))
  if (w[0] === 'npx' || w[0] === 'bunx') w = w.slice(1)
  else if (PM.has(w[0]) && (w[1] === 'exec' || w[1] === 'dlx')) w = w.slice(2)
  while (w[0]?.startsWith('-')) w = w.slice(1) // npx --yes vitest
  // Apple's tools by path (`/usr/bin/xcrun`, `…/usr/bin/swift`) and through xcrun
  w = w.map((x, i) => (i === 0 ? x.replace(/^.*\/(xcrun|swift|xcodebuild)$/, '$1') : x))
  if (w[0] === 'xcrun') {
    w = w.slice(1)
    while (w[0]?.startsWith('-')) {
      // `xcrun -f swift` / `--find` only prints a path
      if (w[0] === '-f' || w[0] === '--find' || w[0] === '--show-sdk-path') return []
      w = w.slice(/^--?(?:sdk|toolchain)$/.test(w[0]) ? 2 : 1)
    }
    w = w.map((x, i) => (i === 0 ? x.replace(/^.*\/(swift|xcodebuild)$/, '$1') : x))
  }
  return w
}

/** `swift package` subcommands that compile (plugins, docs, API diffs); the rest only resolve or print. */
const SWIFT_PACKAGE_BUILDS = new Set(['plugin', 'generate-documentation', 'diagnose-api-breaking-changes'])

/** The script a package manager runs: `npm run build`, `pnpm build`, `yarn test` → 'build' / 'test'. */
function scriptOf(w: string[]): string | null {
  if (!PM.has(w[0])) return null
  const rest = w.slice(1).filter((x) => !x.startsWith('-'))
  if (rest[0] === 'run' || rest[0] === 'run-script') return rest[1] ?? null
  if (w[0] === 'npm') return rest[0] === 'test' || rest[0] === 't' ? 'test' : null
  // pnpm / yarn / bun run a script by its bare name
  const builtins = new Set([
    'install',
    'i',
    'add',
    'remove',
    'up',
    'upgrade',
    'why',
    'list',
    'ls',
    'info',
    'init',
    'link',
    'outdated',
    'config',
    'exec',
    'dlx',
    'create',
    'publish',
    'pack',
    'audit',
    'store',
    'cache'
  ])
  return rest[0] && !builtins.has(rest[0]) ? rest[0] : null
}

function kindOfPart(words: string[]): HeavyKind | null {
  const w = toolWords(words)
  const [t, a] = w
  if (!t) return null
  if (
    w.some((x) => x === '--version' || x === '-v' || x === '--help' || x === '-h') &&
    w.length <= 3
  )
    return null
  // installs
  if (PM.has(t)) {
    if (w.includes('-g') || w.includes('--global')) return null
    if (t === 'yarn' && (!a || a.startsWith('-') || a === 'install' || a === 'add'))
      return 'install'
    if (a === 'ci' || a === 'install' || a === 'i' || a === 'add') return 'install'
  }
  if ((t === 'pod' || t === 'bundle') && a === 'install') return 'install'
  // scripts
  const script = scriptOf(w)
  if (script) {
    if (/^(?:test:)?e2e|^playwright|^test:e2e/.test(script)) return 'e2e'
    if (/^(?:typecheck|type-check|tsc|check-types)/.test(script)) return 'typecheck'
    if (/^test/.test(script)) return 'test'
    if (/^(?:build|dist|release|package|compile|bundle)/.test(script)) return 'build'
    return null
  }
  // tools
  if (t === 'playwright' && a === 'test') return 'e2e'
  if (t === 'cypress' && (a === 'run' || a === 'open')) return 'e2e'
  if (t === 'xcodebuild')
    return w.some((x) => /^-(?:list|showsdks|version|showBuildSettings|showdestinations)$/.test(x))
      ? null
      : 'xcode'
  // SwiftPM compiles with swift-frontend like Xcode does: same cap (one at a time)
  if (t === 'swift' && (a === 'build' || a === 'test' || a === 'run')) return 'xcode'
  if (t === 'swift' && a === 'package')
    return w.slice(2).some((x) => SWIFT_PACKAGE_BUILDS.has(x)) ? 'xcode' : null
  if (t === 'swift-build' || t === 'swift-test' || t === 'swift-run') return 'xcode'
  if (t === 'fastlane') return 'xcode'
  if (t === 'tsc' || t === 'vue-tsc' || t === 'mypy') return 'typecheck'
  if (t === 'vitest' || t === 'jest' || t === 'pytest') {
    // A run of named test files is quick and uses few cores: it does not wait for a slot.
    return w.slice(1).some((x) => TEST_FILE.test(x)) ? null : 'test'
  }
  if ((t === 'cargo' || t === 'go') && a === 'test') return 'test'
  if ((t === 'cargo' || t === 'go') && a === 'build') return 'build'
  if (/^(?:\.\/)?gradlew?$/.test(t))
    return w.some((x) => /test/i.test(x))
      ? 'test'
      : w.some((x) => /assemble|build/i.test(x))
        ? 'build'
        : null
  if (t === 'vite' || t === 'electron-vite' || t === 'next' || t === 'nuxt' || t === 'astro')
    return a === 'build' ? 'build' : null
  if (t === 'webpack' || t === 'electron-builder' || (t === 'esbuild' && w.includes('--bundle')))
    return 'build'
  if (t === 'make')
    return w.some((x) => x === '-n' || x === '-q' || x === '--dry-run') ? null : 'build'
  if (t === 'docker' && (a === 'build' || (a === 'compose' && w.includes('build')))) return 'build'
  if (t === 'turbo' || t === 'nx')
    return w.some((x) => /test/.test(x))
      ? 'test'
      : w.some((x) => /build|typecheck/.test(x))
        ? 'build'
        : null
  return null
}

/**
 * What kind of heavy job a shell command is, or null for an ordinary command. Every simple command in
 * it is looked at (`git pull && npm test`), by its command word only: text in quotes or a heredoc
 * never counts (`git commit -m "npm test fix"` is git). The first heavy part decides.
 */
export function heavyKind(command: string): HeavyKind | null {
  if (!command) return null
  for (const p of shellParts(command)) {
    const k = kindOfPart(p.words)
    if (k) return k
  }
  return null
}

/**
 * An e2e run that opens windows on the screen: Playwright headed / UI / debug, Cypress open, or this
 * app's own suite with COVE_E2E_QUIET=0. Those go one at a time; a headless run (the default) does not.
 */
export function opensWindow(command: string): boolean {
  return /(?:^|\s)--(?:headed|ui|debug)\b|\bPWDEBUG=(?!0)|\bHEADED=(?:1|true)\b|\bCOVE_E2E_QUIET=0\b|\bcypress\s+open\b/.test(
    command
  )
}

/** Short words for the card: "vitest", "a build". */
export function heavyLabel(kind: HeavyKind): string {
  switch (kind) {
    case 'typecheck':
      return 'type check'
    case 'build':
      return 'build'
    case 'test':
      return 'tests'
    case 'e2e':
      return 'e2e tests'
    case 'install':
      return 'install'
    case 'xcode':
      return 'Xcode build'
  }
}

/** How many heavy jobs may run at once on a Mac with this many cores (load-policy.ts has the numbers). */
export { defaultSlots }

/** The Mac is busy by its load alone: the one-minute load average is at least LOAD_POLICY.busyRatio × cores. */
export function loadHigh(load1: number, cores: number): boolean {
  return overBusyLine({ load1, cores })
}

/**
 * The person's two switches (Settings → Advanced, kept per Mac):
 *  - holdBack: "Hold back agents when the Mac is busy" (on by default). Off: the slots stay at the
 *    limit however loaded the Mac is, and the Conductor neither delays nudges nor warns on spawns.
 *  - slots: "Heavy jobs at once": 'auto' (the default for this Mac), 2, 3, 4, 6, 8, or 'none' (no
 *    limit: the gate queues nothing but the one-at-a-time kinds).
 */
export const SLOT_CHOICES = [2, 3, 4, 6, 8] as const
export type SlotChoice = (typeof SLOT_CHOICES)[number]
export interface GovernorSettings {
  holdBack: boolean
  slots: 'auto' | SlotChoice | 'none'
  /** "Most agents working at once": a safety ceiling, 2 to 30 or 'none' (load-policy.ts AGENT_LIMITS). */
  maxAgents: number | 'none'
}
export const DEFAULT_GOVERNOR: GovernorSettings = {
  holdBack: true,
  slots: 'auto',
  maxAgents: AGENT_LIMITS.ceilingDefault
}

/** Read back from the store: anything unknown is the default. */
export function parseGovernor(raw: unknown): GovernorSettings {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Partial<GovernorSettings>
  const slots =
    o.slots === 'none' || SLOT_CHOICES.includes(o.slots as SlotChoice) ? o.slots! : 'auto'
  return { holdBack: o.holdBack !== false, slots, maxAgents: parseCeiling(o.maxAgents) }
}

/** Slots right now (Infinity: no limit), and whether the Conductor holds back for the load. */
export function governorNow(
  settings: GovernorSettings,
  cores: number,
  load1: number,
  /** Busy as main's latch says (hysteresis); by the load alone when not given. */
  busy: boolean = loadHigh(load1, cores)
): { slots: number; holdBack: boolean } {
  const holdBack = settings.holdBack && busy
  if (settings.slots === 'none') return { slots: Infinity, holdBack }
  const base = settings.slots === 'auto' ? defaultSlots(cores) : settings.slots
  return { slots: slotsFor(base, { load1, cores }, holdBack), holdBack }
}

/** Slots while the Mac is busy: half the setting (or the default), 1 when overloaded; else the base. */
export function slotsNow(opts: {
  cores: number
  load1: number
  setting?: number | null
  busy?: boolean
}): number {
  const base =
    opts.setting && opts.setting > 0 ? Math.floor(opts.setting) : defaultSlots(opts.cores)
  return slotsUnderLoad(base, opts, opts.busy ?? loadHigh(opts.load1, opts.cores))
}

/** The card's line while a job waits: "Waiting for a build slot (tests, 1 ahead)". */
export function slotWaitingLine(label: string, ahead: number): string {
  return `Waiting for a build slot (${label}${ahead ? `, ${ahead} ahead` : ''})`
}

/** One Mac load sample, as the Conductor view shows it. */
export interface MacLoad {
  /** All cores together, 0-100. */
  cpu: number
  load1: number
  cores: number
  high: boolean
  /** Superagent's own processes, % of one core summed (as Activity Monitor shows). */
  superagentCpu: number
  /** Infinity is sent as null over IPC: no limit. */
  slots: number | null
  /** "Hold back agents when the Mac is busy" is on and the Mac is busy: fewer heavy jobs at once. */
  holdingBack: boolean
  settings: GovernorSettings
  heavy: { chatId: string; kind: HeavyKind; since: number }[]
  waiting: { chatId: string; kind: HeavyKind; since: number }[]
  /** What Superagent freed after agents finished, this run (their simulators and leftover processes). */
  freed?: { sims: number; procs: number }
  /** Simulators booted now, and the most that may be at once. */
  sims?: { booted: number; max: number }
}
