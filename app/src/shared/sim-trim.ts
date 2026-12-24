/**
 * Clearing what piles up INSIDE a simulator the agents share (2026-12-24: the pool's devices held 130 GB and
 * the "unused for three days" rule never reached them, because they are used every day). Pure: which device
 * may be cleared now. main/sim-trim.ts knows the folders and does the work.
 *
 * Measured on a 21 GB iPhone Duo: 15.9 GB were the lock screen's rendered wallpaper previews
 * (`SnapshotCache.cachedb`), which iOS adds to on every boot and never prunes, and 0.9 GB its own logs. Apps,
 * their data, the keychain and settings are elsewhere and are never touched, so nothing is erased or signed out.
 */

/** By itself: a device smaller than this is not worth the re-render on its next boot. */
export const TRIM_MIN_BYTES = 8e9
/** Low disk, or the person pressed Clean now. */
export const TRIM_MIN_BYTES_LOW = 4e9
/** The same device is not cleared again sooner, unless the person asks. */
export const TRIM_AGAIN_MS = 12 * 60 * 60 * 1000

export interface TrimDevice {
  udid: string
  name: string
  state: string
  sizeBytes: number
}

export type TrimKeep = 'running' | 'held' | 'in-use' | 'kept' | 'not-ours' | 'small' | 'recent'

export interface TrimContext {
  now: number
  /** A conversation holds it or a pane shows it (upper-case UDIDs). */
  held: ReadonlySet<string>
  /** A running command names it (a test, an install). */
  inUse: ReadonlySet<string>
  /** The person marked it Keep. */
  kept: ReadonlySet<string>
  /** Made by Superagent or its agents (the pool). The person's own only go on their own click. */
  ours: (d: TrimDevice) => boolean
  /** Last cleared, ms. */
  trimmedAt: (udid: string) => number | null
  why: 'auto' | 'low-disk' | 'manual'
}

/** Why this device is left alone now; null when it may be cleared. Every "in use" reason comes first. */
export function trimKeep(d: TrimDevice, c: TrimContext): TrimKeep | null {
  const u = d.udid.toUpperCase()
  if (c.held.has(u)) return 'held'
  if (c.inUse.has(u)) return 'in-use'
  if (c.kept.has(u)) return 'kept'
  if (d.state !== 'Shutdown') return 'running'
  if (c.why !== 'manual' && !c.ours(d)) return 'not-ours'
  if (d.sizeBytes < (c.why === 'auto' ? TRIM_MIN_BYTES : TRIM_MIN_BYTES_LOW)) return 'small'
  const at = c.trimmedAt(d.udid)
  if (c.why !== 'manual' && at !== null && c.now - at < TRIM_AGAIN_MS) return 'recent'
  return null
}

/**
 * May the person be asked about it? The large ones nothing clears by itself: switched on while nobody uses it (it
 * is never switched off for that, so it only grew), or no pool device ("iPhone 17 Pro"). `keep` is trimKeep's answer
 * for a Clean now, so a held, tested or kept one is never asked about.
 */
export function trimAsk(d: TrimDevice, keep: TrimKeep | null, c: Pick<TrimContext, 'now' | 'ours' | 'trimmedAt'>): 'switch-off' | 'clear' | null {
  if (d.sizeBytes < TRIM_MIN_BYTES) return null
  const at = c.trimmedAt(d.udid)
  if (at !== null && c.now - at < TRIM_AGAIN_MS) return null
  if (keep === 'running') return d.state === 'Booted' ? 'switch-off' : null
  return keep === null && !c.ours(d) ? 'clear' : null
}

export const TRIM_KEEP_WORDS: Record<TrimKeep, string> = {
  running: 'switched on, and no agent uses it; the clean-up agent asks before switching it off',
  held: 'in use by an agent',
  'in-use': 'a test is using it',
  kept: 'marked Keep',
  'not-ours': 'not one of the shared ones, cleared only when you say so',
  small: 'small',
  recent: 'cleared recently'
}
