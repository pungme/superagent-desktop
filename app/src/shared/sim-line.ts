/**
 * The line for a simulator: who asked first gets it first, and keeps the place after its call ended. Pure.
 *
 * 2026-12-25: there was a visible wait but no line. A call gave up after two minutes, whoever asked next at the
 * right moment got the device, and so agents asked again and again: 2,375 of 2,712 sim_boot calls in four days
 * came back with nothing (up to 48 in a row by one agent), each a request to the model.
 */

export interface InLine {
  chatId: string
  since: number
  /** It was offered the device while busy with something else, and did not take it: the next one goes first. */
  passed?: boolean
  /** It came back to an old place then (its tests were not run by another after all): LINE_MAX_MS counts from here. */
  back?: number
}
/** A place in the line somebody gave up because another agent tests for it. */
export interface Covered {
  chatId: string
  since: number
}

/** Nobody waits longer than this without asking again. */
export const LINE_MAX_MS = 6 * 60 * 60_000

const up = (u: string): string => u.toUpperCase()

export class SimLine {
  private lines = new Map<string, InLine[]>()
  constructor(private save: (json: string) => void = () => undefined) {}

  load(json: string | undefined, now: number): void {
    try {
      const raw = JSON.parse(json || '{}') as Record<string, InLine[]>
      for (const [udid, list] of Object.entries(raw)) {
        const ok = (Array.isArray(list) ? list : []).filter(
          (e) => typeof e?.chatId === 'string' && typeof e.since === 'number' && now - (e.back ?? e.since) < LINE_MAX_MS
        )
        if (ok.length) this.lines.set(up(udid), ok)
      }
    } catch {
      // a broken record: the agents ask again
    }
  }

  private set(udid: string, list: InLine[]): void {
    if (list.length) this.lines.set(up(udid), list)
    else this.lines.delete(up(udid))
    this.save(JSON.stringify(Object.fromEntries(this.lines)))
  }

  of(udid: string): readonly InLine[] {
    return this.lines.get(up(udid)) ?? []
  }

  /** Join at the end, or keep the place it has. `since`: back to a place it had before. */
  join(udid: string, chatId: string, since: number, passed = false, back?: number): void {
    if (this.of(udid).some((e) => e.chatId === chatId)) return
    const list = [...this.of(udid), { chatId, since, ...(passed ? { passed } : {}), ...(back ? { back } : {}) }]
    this.set(udid, list.sort((a, b) => a.since - b.since))
  }

  leave(udid: string, chatId: string): void {
    const list = this.of(udid)
    if (list.some((e) => e.chatId === chatId)) this.set(udid, list.filter((e) => e.chatId !== chatId))
  }

  /**
   * `by` tests for `chats` too: they leave the line and it takes the earliest of their places, its own included.
   * Whoever was before that place stays before it. `front`: one of them had the device already and did not use it.
   * Returns who left, or null when none of them is in the line.
   */
  cover(udid: string, by: string, chats: readonly string[], front?: InLine): Covered[] | null {
    const list = this.of(udid)
    const group = list.filter((e) => e.chatId === by || chats.includes(e.chatId))
    const best = front ?? group.find((e) => !e.passed) ?? group[0]
    if (!best) return null
    const left = (front ? [front, ...group] : group)
      .filter((e) => e.chatId !== by)
      .map(({ chatId, since }) => ({ chatId, since }))
    const rest = (l: readonly InLine[]): InLine[] => l.filter((e) => !group.includes(e))
    const at = front ? 0 : list.indexOf(best)
    const entry: InLine = {
      chatId: by,
      since: front ? Math.min(front.since, ...list.map((e) => e.since)) : best.since,
      ...(best.passed ? { passed: true } : {}),
      ...(best.back ? { back: best.back } : {})
    }
    this.set(udid, [...rest(list.slice(0, at)), entry, ...rest(list.slice(at))])
    return left
  }

  /** Who gets the device next. */
  next(udid: string): InLine | null {
    const list = this.of(udid)
    return list.find((e) => !e.passed) ?? list[0] ?? null
  }

  /** Who goes before `chatId`, or null when it is its turn (or nobody waits). */
  before(udid: string, chatId: string | null): string | null {
    const n = this.next(udid)
    return n && n.chatId !== chatId ? n.chatId : null
  }

  /** 1 for the next one; counts the place it would have when it is not in the line. */
  place(udid: string, chatId: string): number {
    const list = [...this.of(udid)].sort((a, b) => Number(!!a.passed) - Number(!!b.passed))
    const i = list.findIndex((e) => e.chatId === chatId)
    return (i < 0 ? list.length : i) + 1
  }

  /** Somebody got it: those passed over have their turn again. */
  taken(udid: string, chatId: string): void {
    const list = this.of(udid)
    if (list.length)
      this.set(
        udid,
        list
          .filter((e) => e.chatId !== chatId)
          .map(({ chatId: c, since, back }) => ({ chatId: c, since, ...(back ? { back } : {}) }))
      )
  }

  udids(): string[] {
    return [...this.lines.keys()]
  }
}

const nth = (n: number): string =>
  n === 1 ? 'next' : `${n}${n % 100 > 10 && n % 100 < 14 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')}`

/** The answer when a call's wait ran out: it says what happens by itself, so nobody asks again and again. */
export function inLineText(waited: string, place: number): string {
  return `${waited} You are ${nth(place)} in line and keep your place: Superagent gives it to you and sends you a message the moment it is yours. Do not call this again and do not sleep to wait for it. Do other work that needs no simulator, or end your turn with agent_status waiting_on (the simulator).`
}

/** The answer to an open call of an agent whose tests another agent runs now. */
export function coveredText(device: string, by: string): string {
  return `Not waiting for the ${device} simulator any more: ${by} runs your simulator checks in one joined test, and the Conductor sends you the result. Do not start a simulator for them. If you need one for something else, call this again: you join the line at the end.`
}

/** Added to what wakes an agent that was covered: why it is woken after all. */
export function notTestedText(by: string): string {
  return `${by} was to run your simulator checks and did not finish, so you have your place in line back. If you have its result already, just end your turn.`
}

/** Added to what wakes an agent that was to test for others and was cut off: they test for themselves again. */
export const RUN_GIVEN_UP =
  'You were cut off, so the agents you were to test for have their own places back: run only your own checks.'

/** What wakes the agent whose turn it is. */
export function yoursNowText(device: string, udid: string): string {
  return `[Superagent] The ${device} simulator you were in line for is yours now. Call sim_boot with ${udid} and go on with what you needed it for. If you no longer need it, just end your turn: it goes to the next agent.`
}
