import { POOL_NAMES, type PoolDevice } from '../shared/sim-pool'

/** No Electron or real simctl here. Unknown facts always keep the device/apps. */
/** Exact, recorded and unambiguous: never infer a person's device from its familiar name. */
export function sharedAppDevices<T extends PoolDevice>(devices: T[], created: ReadonlySet<string>): T[] {
  return devices.filter((d) => created.has(d.udid.toUpperCase()) &&
    Object.values(POOL_NAMES).includes(d.name) && devices.filter((other) => other.name === d.name).length === 1)
}

/** Apple's own. */
const NEVER_REMOVED = /^com\.apple\./i
export const APP_GRACE_MS = 5 * 60_000
export const APP_UNINSTALL_MS = 10_000
/** A handover looks this long at most before it either sends its one uninstall or gives the device on. */
export const HANDOFF_LOOK_MS = 15_000
/** After an uninstall that failed: one short look whether the app is gone. */
const SETTLE_MS = 5_000
const REQUEST_GRACE_MS = 15_000
export interface AppCleanupDevice { udid: string; shared: boolean; booted: boolean }
export interface AgentSpan { began: number | null; last: number | null }
/** A step an agent left running may install a little after its turn, and clocks differ (a phone's message). */
export const SPAN_SLACK_MS = 60 * 60_000
/**
 * Could this agent have installed what appeared then? Anything not known: yes. `changed`: the last change to the app's
 * folder, where a newer build may have been put into the old one.
 */
export function couldInstall(span: AgentSpan | undefined, installed: number | null, changed: number | null = installed): boolean {
  if (installed === null || !span) return true
  if (span.last !== null && span.last + SPAN_SLACK_MS < installed) return false
  return span.began === null || changed === null || span.began - SPAN_SLACK_MS <= Math.max(installed, changed)
}
/**
 * When chats began, by their first message, in the order the chats were made. One that seems to begin after a chat
 * made later than it has lost its first messages (it was cleared): not known.
 */
export function knownStarts(chats: { id: string; first: number | null }[]): Map<string, number> {
  const out = new Map<string, number>()
  let earliest = Infinity
  for (const { id, first } of [...chats].reverse()) {
    if (first === null) continue
    if (first <= earliest) out.set(id, first)
    earliest = Math.min(earliest, first)
  }
  return out
}
export interface AppCleanupDeps {
  now(): number
  /** Includes owners, panes, reservations, waiters, tests and external Simulator.app. Unknown = false. */
  unused(udid: string, handoff?: boolean): Promise<boolean>
  /** Synchronous final check, after every asynchronous look. */
  unclaimed(udid: string, handoff?: boolean): boolean
  /** The agents in line for it: their apps stay. */
  waiting?(udid: string): string[]
  /** This agent works or waits for something: its apps stay. Not known: it does. */
  active?(chatId: string): boolean
  /** Every agent `active` says yes to now: the possible owners of an app nobody is known for. Null: cannot be told. */
  about?(): string[] | null
  /** When this app's folder was made. Null: not known. */
  installedAt?(bundle: string): Promise<number | null>
  /** When it was last changed. Null: not known. */
  changedAt?(bundle: string): Promise<number | null>
  /** When these agents began and had their last turn. Whoever is missing, or null: not known. */
  spans?(chatIds: string[]): ReadonlyMap<string, AgentSpan>
  /** A pane still shows it. At a handover only test runners go then, never an app someone may be looking at. */
  viewed?(udid: string): boolean
  simctl(args: string[], signal: AbortSignal): Promise<string>
  log(line: string): void
  /** Devices where an uninstall may still be under way. Saved before dispatch, so a crash cannot forget one. */
  saveUncertain?(udids: string[]): void
  /** Whose apps are whose, so that a restart of Superagent does not forget it. */
  saveApps?(json: string): void
}
const inventory = (text: string): Record<string, unknown> => {
  const raw: unknown = JSON.parse(text)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('unknown app inventory')
  return raw as Record<string, unknown>
}
/** What the agent on the device is told, with the one step that ends it. */
export const uncertainAppNote = (udid: string): string =>
  `Superagent's cleanup of old apps on the simulator ${udid} did not finish, so a new build could still be removed. Before you install or test on it, call the sim_boot tool with ${udid} (without share): Superagent restarts it and this is over. Your app may need installing again.`

/**
 * One installed app as the cleaner knows it. `by`: the agents it may belong to. `sure`: it appeared between two looks,
 * while exactly these had the device; otherwise they are only who was about when it was first seen.
 */
interface SeenApp { bundle: string; since: number; by: ReadonlySet<string>; sure: boolean }
/** Stands for "somebody" where the active agents cannot be listed. */
const SOMEBODY = '?'
const strings = (x: unknown): x is string[] => Array.isArray(x) && x.every((v) => typeof v === 'string')
/** One saved app, or as good as never seen when the entry has a wrong shape: then whose it is is not known. */
function savedApp(x: unknown): SeenApp {
  const [bundle, since, by, sure] = Array.isArray(x) ? (x as unknown[]) : []
  return typeof bundle === 'string' && Number.isFinite(since) && strings(by) && typeof sure === 'boolean'
    ? { bundle, since: since as number, by: new Set(by), sure }
    : { bundle: '', since: 0, by: new Set(), sure: false }
}
type SavedApps = Record<string, { had: string[]; apps?: Record<string, [bundle: string, since: number, by: string[], sure: boolean]> }>

/** The value, or null once `signal` fires. */
function orStopped<T>(work: Promise<T>, signal: AbortSignal): Promise<T | null> {
  if (signal.aborted) return Promise.resolve(null)
  return new Promise((resolve, reject) => {
    const stop = (): void => resolve(null)
    signal.addEventListener('abort', stop, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop))
  })
}

export class SimAppCleanup {
  private idle = new Map<string, number>()
  private handoffs = new Map<string, Promise<void>>()
  private lastOwner = new Map<string, string>()
  private seen = new Map<string, Map<string, SeenApp>>()
  /** Who had the device since the last look at its apps: a new app is one of theirs. */
  private tenants = new Map<string, Set<string>>()
  /** Those who claimed it while a look is under way: they stay tenants after it. */
  private during = new Map<string, Set<string>>()
  private requested = new Map<string, number>()
  private running = new Set<string>()
  private flights = new Map<string, Promise<void>>()
  private uncertain = new Set<string>()
  private installUnsafe = new Set<string>()

  constructor(private deps: AppCleanupDeps, uncertain: string[] = [], apps?: string) {
    this.uncertain = new Set(uncertain.map((u) => u.toUpperCase()))
    this.installUnsafe = new Set(this.uncertain)
    try {
      for (const [u, d] of Object.entries(JSON.parse(apps || '{}') as Record<string, { had?: unknown; apps?: unknown } | null>)) {
        // Without who had it since, nothing on it can be put down to anybody: as if never looked at.
        if (!d || !strings(d.had)) continue
        this.tenants.set(u, new Set(d.had))
        if (d.apps && typeof d.apps === 'object' && !Array.isArray(d.apps))
          this.seen.set(u, new Map(Object.entries(d.apps).map(([id, a]) => [id, savedApp(a)])))
      }
    } catch { // a broken record: as if nothing had been looked at yet
      this.tenants.clear()
      this.seen.clear()
    }
  }
  private saveApps(): void {
    if (!this.deps.saveApps) return
    const out: SavedApps = {}
    for (const u of new Set([...this.seen.keys(), ...this.tenants.keys()])) {
      const seen = this.seen.get(u)
      out[u] = {
        had: [...(this.tenants.get(u) ?? [])],
        ...(seen && { apps: Object.fromEntries([...seen].map(([id, a]) => [id, [a.bundle, a.since, [...a.by], a.sure]])) })
      }
    }
    try { this.deps.saveApps(JSON.stringify(out)) } catch (e) { this.deps.log(`sim app owners not saved: ${String(e)}`) }
  }
  /** Only the ones that may still lose an app: a pause after a confirmed removal ends with Superagent's restart. */
  private save(): void { this.deps.saveUncertain?.([...this.installUnsafe]) }
  private had(u: string, chatId: string): void {
    this.during.get(u)?.add(chatId)
    if (this.tenants.get(u)?.has(chatId)) return
    this.tenants.set(u, (this.tenants.get(u) ?? new Set()).add(chatId))
    this.saveApps()
  }

  /** Synchronous claim gate: no ownership can begin during the ONE dispatched uninstall. */
  used(udid: string, chatId?: string): boolean {
    const u = udid.toUpperCase()
    if (chatId) this.had(u, chatId)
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
    if (!owner) return
    this.lastOwner.set(udid.toUpperCase(), owner)
    this.had(udid.toUpperCase(), owner)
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
      const look = new AbortController()
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const flight = this.flights.get(u)
        // One removal is under way already: that was this handover's.
        if (flight) return await flight
        timer = setTimeout(() => look.abort(), HANDOFF_LOOK_MS)
        // The adapter rechecks recorded pool membership, boot state, processes and ownership.
        await orStopped(this.sweep({ udid: u, shared: true, booted: true }, nextOwner, look.signal), look.signal)
        // Sent just before the limit: the device goes on only once that is settled.
        await this.flights.get(u)
      } finally {
        clearTimeout(timer)
        this.handoffs.delete(u)
        release()
      }
    })().catch((e) => this.deps.log(`sim app handover skipped: ${String(e)}`))
    return pending
  }
  note(udid: string): string | undefined {
    return this.installNote(udid)
  }
  installNote(udid: string): string | undefined {
    return this.installUnsafe.has(udid.toUpperCase()) ? uncertainAppNote(udid) : undefined
  }
  /** Only a confirmed successful boot after shutdown, never an 'already booted' response. */
  restarted(udid: string): void {
    const u = udid.toUpperCase()
    if (this.flights.has(u) || this.handoffs.has(u)) return
    this.uncertain.delete(u)
    this.installUnsafe.delete(u)
    this.idle.delete(u)
    this.save()
  }

  /** `nextOwner`: set at a handover, where agents may be waiting and at most one app goes. */
  async sweep(device: AppCleanupDevice, nextOwner?: string, signal = new AbortController().signal): Promise<string[]> {
    const handoff = nextOwner !== undefined
    const udid = device.udid.toUpperCase()
    if (!device.shared || !device.booted || this.running.has(udid) || this.uncertain.has(udid)) return []
    this.running.add(udid)
    const gone: string[] = []
    const available = (): boolean => !signal.aborted && !this.uncertain.has(udid) &&
      (handoff || (!this.handoffs.has(udid) && this.deps.now() - (this.requested.get(udid) ?? -Infinity) >= REQUEST_GRACE_MS)) &&
      this.deps.unclaimed(udid, handoff)
    const safe = async (): Promise<boolean> => (await this.deps.unused(udid, handoff)) && available()
    try {
      if (!(await safe())) { this.idle.delete(udid); return [] }
      const since = this.idle.get(udid) ?? this.deps.now()
      this.idle.set(udid, since)
      // The record keeps everybody until the answer is in: Superagent may stop meanwhile.
      this.during.set(udid, new Set())
      const apps = inventory(await this.deps.simctl(['listapps', udid], signal))
      const fresh = Object.entries(apps).flatMap(([id, value]) => {
        const bundle = (value as { Bundle?: unknown } | null)?.Bundle
        return typeof bundle === 'string' && bundle && !NEVER_REMOVED.test(id) && this.seen.get(udid)?.get(id)?.bundle !== bundle ? [bundle] : []
      })
      const installed = new Map(await Promise.all(
        fresh.map(async (b) => {
          const made = (await this.deps.installedAt?.(b).catch(() => null)) ?? null
          return [b, { made, changed: this.deps.changedAt ? await this.deps.changedAt(b).catch(() => null) : made }] as const
        })
      ))
      const had = new Set(this.tenants.get(udid))
      // Installation identity is the container path from simctl, not just the bundle ID. A reinstall
      // changes it and restarts the grace. A real app without one is never removed.
      // Whose it is: known for certain only when it was not there at the look before and somebody had the device
      // since. Otherwise it may be anybody's who had it, waits for it, or is active at all now, and who was there
      // when it was installed: began before, and had a turn since. Who is on record as having had the device always counts.
      const previous = this.seen.get(udid)
      const inLine = this.deps.waiting?.(udid) ?? []
      let anybody: string[] | null = null
      let spans: ReadonlyMap<string, AgentSpan> = new Map()
      const observed = new Map<string, SeenApp>()
      for (const [id, value] of Object.entries(apps)) {
        const bundle = value && typeof value === 'object' ? (value as Record<string, unknown>).Bundle : null
        if (typeof bundle !== 'string' || !bundle) continue
        const old = previous?.get(id)
        if (old?.bundle === bundle) {
          observed.set(id, old)
          continue
        }
        const sure = !!previous && had.size > 0 && old?.bundle !== ''
        if (!sure && !anybody && !NEVER_REMOVED.test(id)) {
          const about = this.deps.about ? this.deps.about() : this.deps.active ? [SOMEBODY] : []
          // Not to be told now: nothing is decided or written down, the next look tries again.
          if (!about) return []
          anybody = [...new Set([...had, ...inLine, ...about])]
          spans = this.deps.spans?.(anybody) ?? spans
        }
        const may = sure ? had : (anybody ?? []).filter((c) => had.has(c) || couldInstall(spans.get(c), installed.get(bundle)?.made ?? null, installed.get(bundle)?.changed ?? null))
        observed.set(id, { bundle, since: this.deps.now(), by: new Set([...(old?.by ?? []), ...may]), sure })
      }
      this.tenants.set(udid, new Set(this.during.get(udid)))
      this.seen.set(udid, observed)
      this.saveApps()
      for (const [id, value] of Object.entries(apps)) {
        if (!value || typeof value !== 'object') {
          this.deps.log(`sim app cleanup kept ${id}: ownership/type unknown`)
          continue
        }
        const app = value as Record<string, unknown>
        if (NEVER_REMOVED.test(id) || app.ApplicationType === 'System') continue
        if (app.ApplicationType !== 'User' || app.CFBundleIdentifier !== id || !/^[A-Za-z0-9][A-Za-z0-9.-]+$/.test(id)) {
          this.deps.log(`sim app cleanup kept ${id}: ownership/type unknown`)
          continue
        }
        const known = observed.get(id)
        // Read again for every app: agents join and leave the line meanwhile.
        const kept = (): boolean => {
          const line = this.deps.waiting?.(udid) ?? []
          // Never looked before, and somebody else waits: a runner may be theirs.
          if (handoff && !previous && line.some((c) => c !== nextOwner)) return true
          return [...(known?.by ?? [])].some((c) => c === nextOwner || line.includes(c) || (this.deps.active?.(c) ?? true))
        }
        if (kept()) continue
        if (!id.endsWith('.xctrunner')) {
          if (this.deps.viewed?.(udid) || !known) continue
          // With agents about, an app whose agent is not known waits for a time nobody needs the device.
          if (handoff && !known.sure) continue
          // Both the app and, without a handover, the quiet on the device must be old enough.
          const graceSince = handoff ? known.since : Math.max(known.since, since)
          if (this.deps.now() - graceSince < APP_GRACE_MS) continue
        }
        if (!(await safe()) || !available()) { this.idle.delete(udid); break }
        if (kept()) continue
        if (!id.endsWith('.xctrunner') && this.deps.viewed?.(udid)) continue // opened during the last look
        // No await from the last synchronous owner/waiter check to establishing the lease.
        let release!: () => void
        const flight = new Promise<void>((resolve) => { release = resolve })
        this.flights.set(udid, flight)
        this.uncertain.add(udid)
        this.installUnsafe.add(udid)
        try {
          this.save() // If durability fails, never dispatch.
          // Its own signal: a handover's limit never cuts an uninstall that was sent.
          await this.deps.simctl(['uninstall', udid, id], new AbortController().signal)
          gone.push(id)
          this.uncertain.delete(udid)
          this.installUnsafe.delete(udid)
          this.save()
        } catch (e) {
          this.deps.log(`sim app cleanup uncertain on ${udid}: ${String(e)}`)
          // Killing simctl is not a cancellation of CoreSimulator's transaction. Observe the result.
          try {
            const settle = AbortSignal.timeout(SETTLE_MS)
            const after = await orStopped(this.deps.simctl(['listapps', udid], settle), settle)
            if (after !== null && !(id in inventory(after))) {
              gone.push(id)
              this.installUnsafe.delete(udid)
              this.save()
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
    } finally {
      this.during.delete(udid)
      this.running.delete(udid)
    }
    return gone
  }
}
