import type { AppData } from './user-app-files'

/**
 * What each open app keeps, in memory until it is on disk. A write that fails (a full disk) loses
 * nothing: the entries stay here, closing the app does not drop them, it is tried again until it
 * works, and `told` says so to the person. No Electron here, so the tests can make a write fail.
 */
interface Kept {
  data: AppData
  /** Not on disk yet. */
  dirty: boolean
  timer?: ReturnType<typeof setTimeout>
  fails: number
}
const SOON = 500
const AGAIN = [2000, 5000, 15_000, 30_000]

export class AppKeeper {
  private kept = new Map<string, Kept>()
  constructor(
    private io: {
      read: (id: string) => AppData
      write: (id: string, data: AppData) => void
      told: (id: string, unsaved: boolean) => void
    }
  ) {}

  data(id: string): AppData {
    let k = this.kept.get(id)
    if (!k) this.kept.set(id, (k = { data: this.io.read(id), dirty: false, fails: 0 }))
    return k.data
  }
  save(id: string, data: AppData): void {
    this.data(id)
    const k = this.kept.get(id)!
    k.data = data
    k.dirty = true
    k.timer ??= setTimeout(() => this.flush(id), SOON)
  }
  /** Writes what is not on disk yet. False when it could not. */
  flush(id: string): boolean {
    const k = this.kept.get(id)
    if (!k?.dirty) return true
    clearTimeout(k.timer)
    k.timer = undefined
    try {
      this.io.write(id, k.data)
    } catch (e) {
      console.error('[user-apps] could not save', id, e)
      k.timer = setTimeout(() => this.flush(id), AGAIN[Math.min(k.fails, AGAIN.length - 1)])
      if (!k.fails++) this.io.told(id, true)
      return false
    }
    k.dirty = false
    const failed = k.fails > 0
    k.fails = 0
    if (failed) this.io.told(id, false)
    return true
  }
  flushAll(): void {
    for (const id of this.kept.keys()) this.flush(id)
  }
  unsaved(id: string): boolean {
    return !!this.kept.get(id)?.fails
  }
  /** Its page closed: out of memory, but never before it is on disk. */
  release(id: string): void {
    if (this.flush(id)) this.kept.delete(id)
  }
  /** Its folder is going away. */
  forget(id: string): void {
    clearTimeout(this.kept.get(id)?.timer)
    this.kept.delete(id)
  }
}
