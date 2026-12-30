/** No Electron or real simctl here. Unknown facts always keep the device/apps. */
export const APP_GRACE_MS = 5 * 60_000
export interface AppCleanupDevice {
  udid: string
  shared: boolean
  booted: boolean
}
export interface AppCleanupDeps {
  now(): number
  /** Includes owners, panes, reservations, tests and external Simulator.app. Unknown = false. */
  unused(udid: string): Promise<boolean>
  /** Synchronous final check, after every asynchronous look. */
  unclaimed(udid: string): boolean
  simctl(args: string[], signal: AbortSignal): Promise<string>
  log(line: string): void
}

export class SimAppCleanup {
  private idle = new Map<string, number>()
  private running = new Map<string, AbortController>()

  constructor(private deps: AppCleanupDeps) {}

  /** Cancels future commands. NOT a transactional cancellation of an accepted uninstall. */
  used(udid: string): void {
    const key = udid.toUpperCase()
    this.idle.delete(key)
    this.running.get(key)?.abort()
  }

  async sweep(device: AppCleanupDevice): Promise<string[]> {
    const udid = device.udid.toUpperCase()
    if (!device.shared || !device.booted) return []
    if (this.running.has(udid)) return []
    const controller = new AbortController()
    this.running.set(udid, controller)
    const gone: string[] = []
    const safe = async (): Promise<boolean> => {
      const unused = await this.deps.unused(udid)
      return unused && !controller.signal.aborted && this.deps.unclaimed(udid)
    }
    try {
      if (!(await safe())) {
        this.idle.delete(udid)
        return []
      }
      const since = this.idle.get(udid) ?? this.deps.now()
      this.idle.set(udid, since)
      const raw: unknown = JSON.parse(await this.deps.simctl(['listapps', udid], controller.signal))
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('unknown app inventory')
      for (const [id, value] of Object.entries(raw)) {
        if (!value || typeof value !== 'object') continue
        const app = value as Record<string, unknown>
        // Both metadata and identifier must agree. Never infer user-installed from a name/path.
        if (id.toLowerCase().startsWith('com.apple.') || app.ApplicationType === 'System') continue
        if (app.ApplicationType !== 'User' || app.CFBundleIdentifier !== id || !/^[A-Za-z0-9][A-Za-z0-9.-]+$/.test(id)) {
          this.deps.log(`sim app cleanup kept ${id}: ownership/type unknown`)
          continue
        }
        if (!id.endsWith('.xctrunner') && this.deps.now() - since < APP_GRACE_MS) continue
        if (!(await safe())) {
          this.idle.delete(udid)
          break
        }
        await this.deps.simctl(['uninstall', udid, id], controller.signal)
        gone.push(id)
      }
    } catch (e) {
      this.deps.log(`sim app cleanup kept remaining apps on ${udid}: ${controller.signal.aborted ? 'device claimed' : String(e)}`)
    } finally {
      if (this.running.get(udid) === controller) this.running.delete(udid)
    }
    return gone
  }
}
