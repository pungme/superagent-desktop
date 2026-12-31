/**
 * What "Get my invoices" may do now. The person's own press gives it, for what that press asked for; Stop, the end
 * of the turn, a finished month and a failed start take it back. It lives in memory only, so a restart leaves none.
 * Every invoices_ tool needs it when it is called, after every wait and right before anything is written. No Electron.
 */
export type Power = 'mail' | 'sites' | 'add' | 'table' | 'draft'
export interface Run {
  readonly id: string
  readonly chatId: string
  readonly at: number
  readonly powers: readonly Power[]
  /** Only this missing invoice ("Get it"). */
  readonly row?: string
  readonly end: AbortController
}
/** Ends the work it is thrown in: never taken for a mail or a page that could not be read. */
export class Ended extends Error {
  readonly ends = true
}
export const endsWork = (e: unknown): boolean => !!(e as { ends?: boolean } | null)?.ends

const runs = new Map<string, Run>()
const after = new Set<(r: Run) => void>()
export const onRevoke = (f: (r: Run) => void): void => void after.add(f)
export const runOf = (id: string): Run | undefined => runs.get(id)

export function grant(id: string, chatId: string, powers: readonly Power[], row?: string): Run {
  revoke(id)
  const r: Run = { id, chatId, at: Date.now(), powers: [...powers], ...(row ? { row } : {}), end: new AbortController() }
  runs.set(id, r)
  return r
}
/** `only`: just this one, not a later one that took its place. */
export function revoke(id: string, only?: Run): boolean {
  const r = runs.get(id)
  if (!r || (only && r !== only)) return false
  runs.delete(id)
  r.end.abort()
  for (const f of after) f(r)
  return true
}

const NEEDS: Record<Power, string> = {
  mail: 'Looking through the mail needs the person’s “Find my invoices” or “Look again” above its page.',
  sites: 'Going to a company’s site needs the person’s “Get it”, “Look again” or their own words above its page.',
  add: 'Adding a company needs the person to write it above its page.',
  table: 'Making the table needs the person’s “Update the table” above its page.',
  draft: 'A draft needs the person’s “Send to my accountant” above its page, or the address written there.'
}
/** One tool call's hold on the run. */
export class Grip {
  readonly signal: AbortSignal
  private readonly ended: Promise<never>
  constructor(readonly run: Run, call?: AbortSignal) {
    this.signal = call ? AbortSignal.any([run.end.signal, call]) : run.end.signal
    this.ended = new Promise((_, no) => {
      const stop = (): void => no(new Ended('Stopped. Nothing more is done until the person starts it again.'))
      if (this.signal.aborted) stop()
      else this.signal.addEventListener('abort', stop, { once: true })
    })
    this.ended.catch(() => undefined)
  }
  get over(): boolean {
    return this.signal.aborted || runs.get(this.run.id) !== this.run
  }
  check(): void {
    if (this.over) throw new Ended('Stopped. Nothing more is done until the person starts it again.')
  }
  async wait<T>(p: Promise<T>): Promise<T> {
    const r = await Promise.race([p, this.ended])
    this.check()
    return r
  }
}
export function grip(id: string, need: Power, call?: AbortSignal): Grip {
  const r = runs.get(id)
  if (!r) throw new Ended('Nothing runs now. The person starts it with a button above its page.')
  if (!r.powers.includes(need)) throw new Error(`Not in this job. ${NEEDS[need]}`)
  const g = new Grip(r, call)
  g.check()
  return g
}
