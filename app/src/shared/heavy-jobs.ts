/**
 * The heavy-job gate's rules, pure (main/heavy-gate.ts keeps the queue).
 *
 * Eight agents each running a build or a test suite at once took a Mac's load average to 238. A heavy
 * command (a type check, a build, a test suite, an e2e run, an install, xcodebuild) waits for one of a
 * few shared slots before it runs; everything else runs at once. Fewer slots while the Mac is already
 * loaded, so a Mac that is busy with something else is not made busier.
 */

import { shellParts } from './shell-parts'

export type HeavyKind = 'typecheck' | 'build' | 'test' | 'e2e' | 'install' | 'xcode'

const PM = new Set(['npm', 'pnpm', 'yarn', 'bun'])
const TEST_FILE = /(?:\.(?:test|spec)\.[cm]?[jt]sx?|(?:^|\/)test_\w+\.py|_test\.py)$/

/** The tool a part runs: `npx vitest run` → ['vitest', 'run'], `pnpm exec tsc` → ['tsc']. */
function toolWords(words: string[]): string[] {
  let w = words.map((x) => x.replace(/^.*\/node_modules\/\.bin\//, ''))
  if (w[0] === 'npx' || w[0] === 'bunx') w = w.slice(1)
  else if (PM.has(w[0]) && (w[1] === 'exec' || w[1] === 'dlx')) w = w.slice(2)
  while (w[0]?.startsWith('-')) w = w.slice(1) // npx --yes vitest
  return w
}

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
  if (t === 'cypress' && a === 'run') return 'e2e'
  if (t === 'xcodebuild')
    return w.some((x) => /^-(?:list|showsdks|version|showBuildSettings|showdestinations)$/.test(x))
      ? null
      : 'xcode'
  if (t === 'swift' && (a === 'build' || a === 'test')) return 'xcode'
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

/** How many heavy jobs may run at once on a Mac with this many cores: 2 by default, more on big Macs. */
export function defaultSlots(cores: number): number {
  if (cores < 6) return 1
  return Math.min(4, Math.max(2, Math.floor(cores / 8)))
}

/** The Mac is loaded: the one-minute load average is over one and a half times its cores. */
export function loadHigh(load1: number, cores: number): boolean {
  return load1 > cores * 1.5
}

/**
 * The person's two switches (Settings → Advanced, kept per Mac):
 *  - holdBack: "Hold back agents when the Mac is busy" (on by default). Off: the slots stay at the
 *    limit however loaded the Mac is, and the Conductor neither delays nudges nor warns on spawns.
 *  - slots: "Heavy jobs at once": 'auto' (the default for this Mac), 2, 3, 4, or 'none' (no limit:
 *    the gate queues nothing).
 */
export interface GovernorSettings {
  holdBack: boolean
  slots: 'auto' | 2 | 3 | 4 | 'none'
}
export const DEFAULT_GOVERNOR: GovernorSettings = { holdBack: true, slots: 'auto' }

/** Read back from the store: anything unknown is the default. */
export function parseGovernor(raw: unknown): GovernorSettings {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Partial<GovernorSettings>
  const slots =
    o.slots === 2 || o.slots === 3 || o.slots === 4 || o.slots === 'none' ? o.slots : 'auto'
  return { holdBack: o.holdBack !== false, slots }
}

/** Slots right now (Infinity: no limit), and whether the Conductor holds back for the load. */
export function governorNow(
  settings: GovernorSettings,
  cores: number,
  load1: number
): { slots: number; holdBack: boolean } {
  const holdBack = settings.holdBack && loadHigh(load1, cores)
  if (settings.slots === 'none') return { slots: Infinity, holdBack }
  const base = settings.slots === 'auto' ? defaultSlots(cores) : settings.slots
  return { slots: holdBack ? 1 : base, holdBack }
}

/** Slots right now: one while the Mac is loaded, else the setting (or the default). */
export function slotsNow(opts: { cores: number; load1: number; setting?: number | null }): number {
  const base =
    opts.setting && opts.setting > 0 ? Math.floor(opts.setting) : defaultSlots(opts.cores)
  return loadHigh(opts.load1, opts.cores) ? 1 : base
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
  /** "Hold back agents when the Mac is busy" is on and the Mac is busy: heavy jobs run one at a time. */
  holdingBack: boolean
  settings: GovernorSettings
  heavy: { chatId: string; kind: HeavyKind; since: number }[]
  waiting: { chatId: string; kind: HeavyKind; since: number }[]
}
