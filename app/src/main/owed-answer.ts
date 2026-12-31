import { progressUpdates } from '../shared/progress-update'

/**
 * Whether the person is owed words: a message of theirs has none yet. It decides which progress updates
 * are messages (shared/progress-update.ts); the rest is the agent talking to itself.
 *
 * Kept per chat, not per run: an answer is still owed after the run was cut to give it. Only words said in
 * a request made after the message pay it: what was being said when it came cannot answer it, a tool call
 * says nothing, and a sub-agent does not speak for the chat. Beside `Unanswered`, which asks something
 * else (was the message taken up, or must the next run be given it again).
 */
export class OwedAnswer {
  /** The messages without words yet, in the order sent. `read`: the agent has it. `shows`: a picture or a file is part of it. */
  private owing = new Map<string, { read: boolean; shows: boolean }>()
  /** What was said while these messages wait (shared/quick-reply.ts `waitingWords`). */
  readonly told = new Set<string>()
  /** How often words of the turn paid. */
  answers = 0
  /** The message being said, or said last. */
  private saying?: string
  /** Being said when the owed message could first be read: no answer to it. */
  private before?: string
  /** The message that paid: all of its words belong to the answer. */
  private paidBy?: string

  /** `midTurn`: it is read only once a step has come back. */
  asked(midTurn: boolean, id: string, shows = false): void {
    // Nobody waited: what was said for earlier messages is over.
    if (!this.owing.size) this.told.clear()
    this.owing.set(id, { read: false, shows })
    if (!midTurn) this.readable()
  }

  /** A quick reply answered this one (shared/quick-reply.ts); the others still wait. */
  paid(id: string): void {
    this.owing.delete(id)
  }

  /** Whether this message still waits for words. */
  open(id: string): boolean {
    return this.owing.has(id)
  }

  /** A picture or a file sent before this message that the agent has not looked at. Making room, it may have none in sight. */
  unseenBefore(id: string, makingRoom: boolean): boolean {
    for (const [at, m] of this.owing) {
      if (at === id) return false
      if (m.shows && (makingRoom || !m.read)) return true
    }
    return false
  }

  /** How many messages the agent has not read yet. */
  get unread(): number {
    return [...this.owing.values()].filter((m) => !m.read).length
  }

  /** Somebody waits for words. */
  get waiting(): boolean {
    return this.owing.size > 0
  }

  /** Another run took the chat over: whatever it is given, it reads at its start. */
  newRun(): void {
    this.saying = this.paidBy = undefined
    this.readable()
  }

  /** True when this event's words are for the person. */
  event(e: Record<string, unknown>): boolean {
    if (e.parent_tool_use_id) return false
    const message = e.message as { id?: string; content?: unknown } | undefined
    const parts = Array.isArray(message?.content) ? (message.content as { type?: string; text?: unknown }[]) : []
    if (e.type === 'result') {
      // A turn that ended well has said what it had to say; one that failed or was cut has not.
      if (e.is_error !== true) this.settle()
      this.readable()
      return false
    }
    if (e.type === 'user') {
      if (parts.some((p) => p.type === 'tool_result')) this.readable()
      return false
    }
    if (e.type !== 'assistant') return false
    const id = message?.id
    this.saying = id
    const words =
      progressUpdates(e).length > 0 || parts.some((p) => p.type === 'text' && typeof p.text === 'string' && !!p.text.trim())
    if (!words) return false
    if ([...this.owing.values()].some((m) => m.read) && (id === undefined || id !== this.before)) {
      this.settle()
      this.answers++
      this.paidBy = id
      return true
    }
    return id !== undefined && id === this.paidBy
  }

  /** What it has read is answered. */
  private settle(): void {
    for (const [id, m] of this.owing) if (m.read) this.owing.delete(id)
  }

  private readable(): void {
    const unread = [...this.owing.values()].filter((m) => !m.read)
    if (!unread.length) return
    for (const m of unread) m.read = true
    this.before = this.saying
  }
}
