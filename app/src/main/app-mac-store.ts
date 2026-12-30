import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import type { Cipher, GenStore } from './login-vault'
import type { Folder } from './app-fence'
import type { MacEvent } from '../shared/user-app-mac'

/**
 * What the person allowed each of their apps, and what the apps did with it. Beside logins.vault,
 * sealed with the same Keychain key, and nowhere else: a row in cove.db or a file in the app's folder
 * could be written by an agent's shell. As with "Always" for a login (login-vault.ts GenStore), a file
 * put back from an older copy, or a count that is gone, allows nothing: taking a yes back stays so.
 *
 * What the apps did is in a second sealed file without a count: it decides nothing.
 */
export interface AppGrant {
  /** Of the whole request: helpers, inputs, limits, and what the scripts hold (user-app-mac.ts). */
  mark: string
  folder: Folder | null
  at: number
}
interface Allowed {
  gen: number
  apps: Record<string, AppGrant>
  /** Apps that ever had a yes: what they keep may hold what they read. Never cleared while the app is there. */
  ever: string[]
}
const MAGIC = 'superagent-apps'
const LOG_MAGIC = 'superagent-apps-log'
export const EVENTS_KEPT = 100
/** How soon a write that failed is tried again. */
export const RETRY_MS = 5000

export class AppMacStore {
  private data: Allowed | null = null
  private events: Record<string, MacEvent[]> | null = null
  /** Taken back, also when that could not be written: these are off until the person says yes again. */
  private readonly halted = new Set<string>()
  /** Of those, the ones an older file would bring back after a restart: neither it nor the count could be written. */
  private readonly owed = new Set<string>()
  private again: ReturnType<typeof setTimeout> | undefined
  private late: ReturnType<typeof setTimeout> | undefined

  constructor(
    private readonly path: string,
    private readonly cipher: () => Cipher | null,
    private readonly gens: GenStore,
    /** What `unsaved` says is another now. */
    private readonly settled: () => void = () => undefined
  ) {}

  private open(path: string, magic: string): Record<string, unknown> | null {
    const c = this.cipher()
    if (!c || !existsSync(path)) return null
    try {
      const text = c.open(readFileSync(path))
      const p = text ? (JSON.parse(text) as Record<string, unknown>) : null
      return p?.magic === magic ? p : null
    } catch {
      return null
    }
  }
  private write(path: string, body: object): void {
    const c = this.cipher()
    if (!c) throw new Error('The Keychain key is not available')
    writeFileSync(`${path}.tmp`, c.seal(JSON.stringify(body)), { mode: 0o600 })
    renameSync(`${path}.tmp`, path)
  }

  private load(): Allowed {
    if (this.data) return this.data
    const kept = this.gens.read()
    const p = this.open(this.path, MAGIC) as unknown as Allowed | null
    const gen = typeof p?.gen === 'number' ? p.gen : 0
    // Only a file that is as new as the count says. No count here (no Keychain): nothing carries over.
    const good = !!p && typeof kept === 'number' && gen >= kept
    const ever = Array.isArray(p?.ever) ? p.ever.filter((x) => typeof x === 'string') : []
    const data = {
      gen: Math.max(gen, typeof kept === 'number' ? kept : 0),
      apps: good && p.apps && typeof p.apps === 'object' ? p.apps : {},
      ever
    }
    // The Keychain may only not be ready yet: asked again the next time.
    if (this.cipher()) this.data = data
    return data
  }
  private save(): void {
    const d = this.load()
    d.gen += 1
    this.write(this.path, { magic: MAGIC, ...d })
    // File first, then the count: a crash in between is a newer file, which is fine.
    if (!this.gens.write(d.gen)) console.error('[app-mac] the count could not be raised')
  }

  grant(app: string): AppGrant | null {
    if (this.halted.has(app)) return null
    const d = this.load()
    return Object.hasOwn(d.apps, app) ? d.apps[app] : null
  }
  granted = (): string[] => Object.keys(this.load().apps).filter((a) => !this.halted.has(a))
  everAllowed = (app: string): boolean => this.load().ever.includes(app)

  /** False when it could not be kept: then nothing is allowed. */
  allow(app: string, g: AppGrant): boolean {
    const d = this.load()
    const was = d.apps[app]
    d.apps[app] = g
    if (!d.ever.includes(app)) d.ever.push(app)
    try {
      this.save()
    } catch (e) {
      if (was) d.apps[app] = was
      else delete d.apps[app]
      console.error('[app-mac] a yes could not be kept', String(e))
      return false
    }
    this.halted.delete(app)
    // That file holds no yes of an app that was taken back meanwhile either.
    if (this.owed.size) {
      this.owed.clear()
      this.settled()
    }
    return true
  }
  /**
   * Off from this moment, and after a restart. The count goes up first: then the file that still says
   * yes is older than it and allows nothing, also when the new one is never written. (The other apps'
   * yeses are in that file too: they would be asked again, the safe way round.)
   */
  takeBack(app: string): void {
    this.halted.add(app)
    const d = this.load()
    if (!Object.hasOwn(d.apps, app)) return
    delete d.apps[app]
    this.owed.add(app)
    this.writeOwed()
  }
  /** Taken back, but only until Superagent quits: it is tried again, and the person is told. */
  unsaved = (app: string): boolean => this.owed.has(app)
  /** Before Superagent quits, and every few seconds while something is owed. */
  tryAgain(): void {
    if (this.owed.size) this.writeOwed()
  }
  private writeOwed(): void {
    clearTimeout(this.again)
    this.again = undefined
    const d = this.load()
    d.gen += 1
    let counted = false
    let written = false
    try {
      counted = this.gens.write(d.gen)
    } catch (e) {
      console.error('[app-mac] the count could not be raised', String(e))
    }
    try {
      this.write(this.path, { magic: MAGIC, ...d })
      written = true
    } catch (e) {
      console.error('[app-mac] taking back could not be written', String(e))
    }
    // Either one is enough for the yes to stay taken back. Without the count an older copy of the file
    // would count again, without the file the others' yeses are lost: so both are wanted in the end.
    if (counted || written) {
      if (this.owed.size) {
        this.owed.clear()
        this.settled()
      }
    }
    // No Keychain here: no yes outlives a restart anyway, and there is nothing to raise.
    if (written && (counted || this.gens.read() === 'unavailable')) return
    this.again = setTimeout(() => this.writeOwed(), RETRY_MS)
    this.again.unref?.()
  }

  /** The app is gone, with what it kept. */
  forget(app: string): void {
    this.takeBack(app)
    const d = this.load()
    if (d.ever.includes(app)) {
      d.ever = d.ever.filter((x) => x !== app)
      try {
        this.save()
      } catch {
        // an id is never used again
      }
    }
    const log = this.log()
    if (!log[app]) return
    delete log[app]
    this.saveLog()
  }

  private log(): Record<string, MacEvent[]> {
    if (this.events) return this.events
    const p = this.open(`${this.path}.log`, LOG_MAGIC)
    return (this.events = Object.assign(Object.create(null), p?.apps ?? {}) as Record<string, MacEvent[]>)
  }
  did(app: string, e: MacEvent): void {
    const log = this.log()
    log[app] = [e, ...(log[app] ?? [])].slice(0, EVENTS_KEPT)
    // An app may read every minute: written once for a while of it.
    this.late ??= setTimeout(() => this.saveLog(), 3000)
    this.late.unref?.()
  }
  eventsOf = (app: string): MacEvent[] => this.log()[app] ?? []
  saveLog(): void {
    clearTimeout(this.late)
    this.late = undefined
    if (!this.events) return
    try {
      this.write(`${this.path}.log`, { magic: LOG_MAGIC, apps: this.events })
    } catch (e) {
      console.error('[app-mac] the list of what apps did could not be written', String(e))
    }
  }
}
