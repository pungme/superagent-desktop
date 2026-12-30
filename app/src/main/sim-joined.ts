/**
 * Joined test runs: one agent (`by`) runs the simulator checks of others too, so those are out of the simulator's
 * line. Kept on disk, apart from the line, until the Conductor says the results are in or `by` is done: before that
 * the covered agents wait for a result nobody else will give them, whatever happens to `by` or to Superagent.
 * What ends a run, and who goes back, is sim-handoff.ts; this is only the list.
 */
import type { Covered } from '../shared/sim-line'

export interface JoinedRun {
  udid: string
  by: string
  at: number
  /** With the places they had. */
  covers: Covered[]
  /** The place `by` had in line for itself, and the one it has for this run (the earliest of all of them). */
  own?: number
  place?: number
  /** The device was on and `by`'s: the run has begun. Until then a device let go means there was none. A build or a
   *  look at the devices is no beginning: the boot may still fail. */
  started?: boolean
  /** The last turn of `by` ended by itself; it is not cut off, only quiet. */
  resting?: boolean
  /** The Conductor was asked about it, and `by` did not work since. */
  asked?: boolean
  /** Cut off since then (a usage limit, a restart) and not going on. Not on disk. */
  cut?: number
  /** Last seen at work. Not on disk. */
  busyAt?: number
  /** Not at work since then, as far as was seen. Not on disk. */
  idleSince?: number
}

export class JoinedRuns {
  private runs: JoinedRun[] = []
  constructor(private store: (json: string) => void = () => undefined) {}

  load(json: string | undefined): void {
    try {
      const raw = JSON.parse(json || '[]') as JoinedRun[]
      this.runs = (Array.isArray(raw) ? raw : []).filter(
        (r) =>
          typeof r?.udid === 'string' &&
          typeof r.by === 'string' &&
          typeof r.at === 'number' &&
          Array.isArray(r.covers) &&
          r.covers.length > 0 &&
          r.covers.every((c) => typeof c?.chatId === 'string' && typeof c.since === 'number')
      )
    } catch {
      this.runs = [] // a broken record: the agents ask again
    }
  }

  save(): void {
    this.store(JSON.stringify(this.runs.map(({ cut: _cut, busyAt: _busyAt, idleSince: _idleSince, ...r }) => r)))
  }

  all(): readonly JoinedRun[] {
    return this.runs
  }

  on(udid: string): JoinedRun[] {
    return this.runs.filter((r) => r.udid === udid.toUpperCase())
  }

  of(by: string, udid: string): JoinedRun | undefined {
    return this.on(udid).find((r) => r.by === by)
  }

  /** Who tests for `chatId` on this device. */
  covering(chatId: string, udid: string): JoinedRun | undefined {
    return this.on(udid).find((r) => r.covers.some((c) => c.chatId === chatId))
  }

  /** `by` tests for these too; nobody is covered twice. */
  add(udid: string, by: string, covers: readonly Covered[], now: number): JoinedRun {
    for (const c of covers) this.uncover(c.chatId, udid)
    let r = this.of(by, udid)
    if (!r) this.runs.push((r = { udid: udid.toUpperCase(), by, at: now, covers: [] }))
    // What it did so far was for the others.
    r.started = r.asked = false
    r.idleSince = undefined
    r.covers.push(...covers.map(({ chatId, since }) => ({ chatId, since })))
    this.save()
    return r
  }

  /** It asks for the device itself, or has it: its own turn, nothing to give back later. */
  uncover(chatId: string, udid: string): void {
    const r = this.covering(chatId, udid)
    if (!r) return
    r.covers = r.covers.filter((c) => c.chatId !== chatId)
    if (r.covers.length) this.save()
    else this.drop(r)
  }

  set(r: JoinedRun, change: Pick<JoinedRun, 'started' | 'resting' | 'asked'>): void {
    if (Object.entries(change).every(([k, v]) => !!r[k as 'started' | 'resting' | 'asked'] === v)) return
    Object.assign(r, change)
    this.save()
  }

  /** False when it was over already, so nobody goes back twice. */
  drop(r: JoinedRun): boolean {
    if (!this.runs.includes(r)) return false
    this.runs = this.runs.filter((x) => x !== r)
    this.save()
    return true
  }
}
