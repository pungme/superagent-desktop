/**
 * Simulators agents boot, and when they go. Each booted simulator is a whole iOS (some 230
 * processes, 1–2 GB, and a steady CPU cost): on 2026-11-29 two booted simulators and eight
 * agents building at once took the load average to 238. So:
 *
 *  - an agent's simulator is shut down once its turn has ended and it has stayed idle for
 *    SIM_TURN_IDLE_MS (a new turn cancels that), unless a pane shows it or a command still
 *    running names it (an xcodebuild test the agent left in the background);
 *  - a closed or deleted conversation's simulators go at once;
 *  - no more than MAX_BOOTED are booted: before booting another, the least recently used one
 *    whose agent is not working and runs no test is shut down at once. If every owner is working it boots anyway, and says so.
 *
 * A simulator the person started themselves (there at Superagent's first look, nobody's) is
 * never touched. Pure: no Electron, no simctl, so it is tested directly (sim-idle.test.ts).
 */

/** After a turn ends, how long an agent's simulator stays booted. */
export const SIM_TURN_IDLE_MS = 3 * 60 * 1000
/** At most this many simulators booted at once, across all agents (enforced in sim-cleanup.ts's boot wait). */
export const MAX_BOOTED = 1

export interface BootContext {
  /** The simulators booted now. */
  booted: string[]
  /** The conversation that owns a simulator, if any. */
  ownerOf: (udid: string) => string | null
  /** The simulators there at Superagent's first look: the person's own when nobody owns them. */
  baseline: ReadonlySet<string>
  /** A pane is showing it (frames going to a window). */
  mirroring: (udid: string) => boolean
  /** The conversation's agent is in the middle of a turn. */
  generating: (chatId: string) => boolean
  /** Simulators a running command names (xcodebuild -destination id=…, simctl … <udid>). */
  inUse?: ReadonlySet<string>
  /** When it was last used (ms): its owner's last sim tool call, else simctl's lastUsedAt. */
  lastUsed: (udid: string) => number
  max?: number
  /** The conversation that is booting (its own simulators may go at once). */
  selfChat?: string
  now?: number
}

/**
 * Ours to shut down: owned by a conversation. A simulator nobody owns is the person's (booted by hand
 * or from Xcode), whenever it appeared, and is never touched. `baseline` stays for callers that log it.
 */
const ours = (c: BootContext, udid: string): boolean => c.ownerOf(udid) !== null

/** Could be shut down right now without taking it from someone using it. */
export function idleSimulator(c: BootContext, udid: string): boolean {
  if (!ours(c, udid) || c.mirroring(udid) || c.inUse?.has(udid.toUpperCase())) return false
  const owner = c.ownerOf(udid)
  return !(owner && c.generating(owner))
}

/**
 * Before `udid` is booted: which booted simulators to shut down first so that no more than
 * `max` are booted, least recently used first. `over` is true when that could not be done
 * (every one is in use or the person's), and the boot goes ahead anyway.
 */
export function roomForBoot(c: BootContext, udid: string): { shutDown: string[]; over: boolean } {
  const max = c.max ?? MAX_BOOTED
  const key = udid.toUpperCase()
  const booted = c.booted.filter((u) => u.toUpperCase() !== key)
  if (booted.length < c.booted.length) return { shutDown: [], over: false } // already booted
  const need = booted.length + 1 - max
  if (need <= 0) return { shutDown: [], over: false }
  // An agent whose turn ended and that runs nothing (no command names the device) gives its simulator
  // up at once (2026-12-08: waiting three more minutes left #202 queued behind two finished agents).
  // Never one whose agent works or runs a test: that is idleSimulator's rule.
  const candidates = booted
    .filter((u) => idleSimulator(c, u))
    .sort((a, b) => c.lastUsed(a) - c.lastUsed(b))
  const shutDown = candidates.slice(0, need)
  return { shutDown, over: shutDown.length < need }
}

/** A closed or deleted conversation: its booted simulators that nobody is watching. */
export function simulatorsOfChat(
  chatId: string,
  booted: string[],
  ownerOf: (udid: string) => string | null,
  mirroring: (udid: string) => boolean
): string[] {
  return booted.filter((u) => ownerOf(u) === chatId && !mirroring(u))
}

/**
 * The simulators a running command names, from `ps -Ao args` lines. A simulator's own
 * processes carry its UDID in their path (…/CoreSimulator/Devices/<UDID>/…) and do not count;
 * a test run (`xcodebuild … -destination id=<UDID>`, `simctl launch <UDID> …`) does.
 */
export function simulatorsNamedByCommands(lines: string[], udids: string[]): Set<string> {
  const out = new Set<string>()
  const want = udids.map((u) => u.toUpperCase())
  for (const raw of lines) {
    const line = raw.toUpperCase()
    if (line.includes('/CORESIMULATOR/DEVICES/') || line.includes('LAUNCHD_SIM')) continue
    for (const u of want) if (line.includes(u)) out.add(u)
  }
  return out
}

/**
 * In use by someone: any conversation on it (its owner, or another sharing it) is mid-turn. Being the
 * owner is not what counts: a second conversation the person let share the device may be working.
 */
export function usedByAnyone(users: string[], generating: (chatId: string) => boolean): boolean {
  return users.some((c) => generating(c))
}
