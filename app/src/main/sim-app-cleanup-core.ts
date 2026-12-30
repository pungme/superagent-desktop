import { POOL_NAMES, type PoolDevice } from '../shared/sim-pool'

/** No Electron or real simctl here. Unknown facts always keep the device/apps. */
/** Exact, recorded and unambiguous: never infer a person's device from its familiar name. */
export function sharedAppDevices<T extends PoolDevice>(devices: T[], created: ReadonlySet<string>): T[] {
  return devices.filter((d) => created.has(d.udid.toUpperCase()) &&
    Object.values(POOL_NAMES).includes(d.name) && devices.filter((other) => other.name === d.name).length === 1)
}

export const APP_GRACE_MS = 5 * 60_000
export const APP_UNINSTALL_MS = 10_000
const REQUEST_GRACE_MS = 15_000
export interface AppCleanupDevice { udid: string; shared: boolean; booted: boolean }
export interface AppCleanupDeps {
  now(): number
  /** Includes owners, panes, reservations, waiters, tests and external Simulator.app. Unknown = false. */
  unused(udid: string, handoff?: boolean): Promise<boolean>
  /** Synchronous final check, after every asynchronous look. */
  unclaimed(udid: string, handoff?: boolean): boolean
  /** A pane still shows it. At a handover only test runners go then, never an app someone may be looking at. */
  viewed?(udid: string): boolean
  simctl(args: string[], signal: AbortSignal): Promise<string>
  log(line: string): void
  /** Persist before dispatch, so a crash/restart cannot forget an uncertain uninstall. */
  saveUncertain?(udids: string[]): void
}
const inventory = (text: string): Record<string, unknown> => {
  const raw: unknown = JSON.parse(text)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('unknown app inventory')
  return raw as Record<string, unknown>
}
export const UNCERTAIN_APP_NOTE = 'Simulator app cleanup did not finish reliably. Your app may need installing again. Cleanup is paused until this simulator restarts; restart it before installing or testing a new build.'

export class SimAppCleanup {
  private idle = new Map<string, number>()
  private handoffs = new Map<string, Promise<void>>()
  private lastOwner = new Map<string, string>()
  private seen = new Map<string, Map<string, { bundle: string; since: number }>>()
  private requested = new Map<string, number>()
  private running = new Set<string>()
  private flights = new Map<string, Promise<void>>()
  private uncertain = new Set<string>()
  private installUnsafe = new Set<string>()

  constructor(private deps: AppCleanupDeps, uncertain: string[] = []) {
    this.uncertain = new Set(uncertain.map((u) => u.toUpperCase()))
    this.installUnsafe = new Set(this.uncertain)
  }
  private save(): void { this.deps.saveUncertain?.([...this.uncertain]) }

  /** Synchronous claim gate: no ownership can begin during the ONE dispatched uninstall. */
  used(udid: string): boolean {
    const u = udid.toUpperCase()
    this.idle.delete(u)
    this.requested.set(u, this.deps.now())
    return !this.flights.has(u) && !this.handoffs.has(u)
  }
  /** Stop the sweep immediately; await only its dispatched operation and bounded reconciliation. */
  async beforeUse(udid: string): Promise<string | undefined> {
    const u = udid.toUpperCase()
    this.used(u)
    await this.handoffs.get(u)
    await this.flights.get(u)
    this.used(u)
    return this.note(u)
  }
  released(udid: string, owner: string | null): void {
    if (owner) this.lastOwner.set(udid.toUpperCase(), owner)
  }
  /** Reserve the ownership gap synchronously. The incoming agent gets no mutation rights yet. */
  handoff(udid: string, nextOwner: string): Promise<void> {
    const u = udid.toUpperCase()
    const existing = this.handoffs.get(u)
    if (existing) return existing
    if (this.lastOwner.get(u) === nextOwner || this.uncertain.has(u)) return Promise.resolve()
    let release!: () => void
    const pending = new Promise<void>((resolve) => { release = resolve })
    this.handoffs.set(u, pending)
    void (async () => {
      try {
        await this.flights.get(u)
        // The adapter rechecks recorded pool membership, boot state, processes and ownership.
        await this.sweep({ udid: u, shared: true, booted: true }, true)
      } finally {
        this.handoffs.delete(u)
        release()
      }
    })().catch((e) => this.deps.log(`sim app handover skipped: ${String(e)}`))
    return pending
  }
  note(udid: string): string | undefined {
    return this.uncertain.has(udid.toUpperCase()) ? UNCERTAIN_APP_NOTE : undefined
  }
  installNote(udid: string): string | undefined {
    return this.installUnsafe.has(udid.toUpperCase()) ? UNCERTAIN_APP_NOTE : undefined
  }
  /** Only a confirmed successful boot after shutdown, never an 'already booted' response. */
  restarted(udid: string): void {
    const u = udid.toUpperCase()
    if (this.flights.has(u) || this.handoffs.has(u)) return
    this.uncertain.delete(u)
    this.installUnsafe.delete(u)
    this.idle.delete(u)
    this.seen.delete(u)
    this.save()
  }

  async sweep(device: AppCleanupDevice, handoff = false): Promise<string[]> {
    const udid = device.udid.toUpperCase()
    if (!device.shared || !device.booted || this.running.has(udid) || this.uncertain.has(udid)) return []
    this.running.add(udid)
    const signal = new AbortController().signal
    const gone: string[] = []
    const available = (): boolean => !this.uncertain.has(udid) &&
      (handoff || (!this.handoffs.has(udid) && this.deps.now() - (this.requested.get(udid) ?? -Infinity) >= REQUEST_GRACE_MS)) &&
      this.deps.unclaimed(udid, handoff)
    const safe = async (): Promise<boolean> => (await this.deps.unused(udid, handoff)) && available()
    try {
      if (!(await safe())) { this.idle.delete(udid); return [] }
      const since = this.idle.get(udid) ?? this.deps.now()
      this.idle.set(udid, since)
      const apps = inventory(await this.deps.simctl(['listapps', udid], signal))
      // Installation identity is the container path from simctl, not just the bundle ID. A reinstall
      // changes it and restarts the grace. Missing identity never qualifies a real app at handover.
      const previous = this.seen.get(udid) ?? new Map<string, { bundle: string; since: number }>()
      const observed = new Map<string, { bundle: string; since: number }>()
      for (const [id, value] of Object.entries(apps)) {
        const bundle = value && typeof value === 'object' ? (value as Record<string, unknown>).Bundle : null
        if (typeof bundle !== 'string' || !bundle) continue
        const old = previous.get(id)
        observed.set(id, { bundle, since: old?.bundle === bundle ? old.since : this.deps.now() })
      }
      this.seen.set(udid, observed)
      for (const [id, value] of Object.entries(apps)) {
        if (!value || typeof value !== 'object') {
          this.deps.log(`sim app cleanup kept ${id}: ownership/type unknown`)
          continue
        }
        const app = value as Record<string, unknown>
        if (id.toLowerCase().startsWith('com.apple.') || app.ApplicationType === 'System') continue
        if (app.ApplicationType !== 'User' || app.CFBundleIdentifier !== id || !/^[A-Za-z0-9][A-Za-z0-9.-]+$/.test(id)) {
          this.deps.log(`sim app cleanup kept ${id}: ownership/type unknown`)
          continue
        }
        if (!id.endsWith('.xctrunner')) {
          if (this.deps.viewed?.(udid)) continue
          const graceSince = handoff ? observed.get(id)?.since : since
          if (graceSince === undefined || this.deps.now() - graceSince < APP_GRACE_MS) continue
        }
        if (!(await safe()) || !available()) { this.idle.delete(udid); break }
        if (!id.endsWith('.xctrunner') && this.deps.viewed?.(udid)) continue // opened during the last look
        // No await from the last synchronous owner/waiter check to establishing the lease.
        let release!: () => void
        const flight = new Promise<void>((resolve) => { release = resolve })
        this.flights.set(udid, flight)
        this.uncertain.add(udid)
        try {
          this.save() // If durability fails, never dispatch.
          await this.deps.simctl(['uninstall', udid, id], signal)
          gone.push(id)
          this.uncertain.delete(udid)
          this.save()
        } catch (e) {
          this.uncertain.add(udid)
          this.installUnsafe.add(udid)
          this.deps.log(`sim app cleanup uncertain on ${udid}: ${String(e)}`)
          // Killing simctl is not a cancellation of CoreSimulator's transaction. Observe the result.
          try {
            const after = inventory(await this.deps.simctl(['listapps', udid], signal))
            if (!(id in after)) {
              gone.push(id)
              this.installUnsafe.delete(udid)
              this.deps.log(`sim app cleanup confirmed ${id} absent; further cleanup paused until restart`)
            }
          } catch { /* Unknown: hand over with a note, but fence new installs until restart. */ }
          break
        } finally {
          this.flights.delete(udid)
          release()
        }
        if (handoff) break // One pre-existing app, never drain a whole device before granting it.
      }
    } catch (e) {
      this.deps.log(`sim app cleanup kept remaining apps on ${udid}: ${String(e)}`)
    } finally { this.running.delete(udid) }
    return gone
  }
}
