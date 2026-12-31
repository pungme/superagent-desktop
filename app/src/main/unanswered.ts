/**
 * What was sent to a run and has not been answered yet, so a message that takes over can carry it
 * along (2026-12-22: "apple" sent inside a step, then a takeover: the CLI took "apple" up on its way
 * out, was cut, and nobody ever answered it).
 *
 * A message is open until the agent says or does something in a request made after it: the first one
 * of a turn from the next thing said, one sent mid-turn only after a step has come back (or the turn
 * has ended), because that is when the CLI reads it. Thinking is no answer; a sub-agent's work is not
 * the chat's.
 */
export interface Sent<T> {
  item: T
  /** Still folding in main: the agent has not been given it. */
  held: boolean
  /** A request can have carried it. */
  read?: true
}
interface Entry<T> extends Omit<Sent<T>, 'read'> {
  /** Set once a request can carry it: the message being said then, which cannot be its answer. */
  gate?: { id?: string }
}

export class Unanswered<T> {
  private sent: Entry<T>[] = []
  /** The message the agent is saying, or said last. */
  private saying?: string

  /** `queuesTurns`: a message waiting when the turn ends becomes a turn of its own (Claude). */
  constructor(private readonly queuesTurns: boolean) {}

  /** `opens`: it starts a turn. `held`: not written yet (see `written`). */
  add(item: T, how: { held?: boolean; opens?: boolean }): void {
    this.sent.push({
      item,
      held: !!how.held,
      ...(how.opens && !how.held ? { gate: { id: this.saying } } : {})
    })
  }

  /** What was held has been written, as the start of a turn. */
  written(): void {
    for (const s of this.sent)
      if (s.held) {
        s.held = false
        s.gate = { id: this.saying }
      }
  }

  event(e: Record<string, unknown>): void {
    if (e.parent_tool_use_id) return
    if (e.type === 'result') {
      this.sent = this.sent.filter((s) => s.held || (this.queuesTurns && !s.gate))
      this.openGates()
      return
    }
    const message = e.message as { id?: string; content?: unknown } | undefined
    const parts = Array.isArray(message?.content) ? (message.content as { type?: string }[]) : []
    if (e.type === 'user') {
      if (parts.some((p) => p.type === 'tool_result')) this.openGates()
      return
    }
    if (e.type !== 'assistant') return
    const id = message?.id
    if (parts.some((p) => p.type === 'text' || p.type === 'tool_use'))
      this.sent = this.sent.filter((s) => !s.gate || (id !== undefined && id === s.gate.id))
    this.saying = id
  }

  /** Somebody else carries this one. */
  drop(item: T): void {
    this.sent = this.sent.filter((s) => s.item !== item)
  }

  /** The same without taking it: what is open right now. */
  open(): Sent<T>[] {
    return this.sent.map(({ item, held, gate }) => ({ item, held, read: !held && gate ? true : undefined }))
  }

  /** Sent, and no request can have carried it yet. */
  unread(): T[] {
    return this.sent.filter((s) => s.held || !s.gate).map((s) => s.item)
  }

  /** Everything still open, oldest first; it is the caller's from here. */
  take(): Sent<T>[] {
    return this.sent.splice(0).map(({ item, held, gate }) => ({ item, held, read: !held && gate ? true : undefined }))
  }

  private openGates(): void {
    for (const s of this.sent) if (!s.held) s.gate ??= { id: this.saying }
  }
}
