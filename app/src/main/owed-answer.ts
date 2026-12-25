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
  /** A message the agent has not been given yet, and one it has: both at once when a second comes meanwhile. */
  private unread = false
  private read = false
  /** How often words of the turn paid. */
  answers = 0
  /** The message being said, or said last. */
  private saying?: string
  /** Being said when the owed message could first be read: no answer to it. */
  private before?: string
  /** The message that paid: all of its words belong to the answer. */
  private paidBy?: string

  /** `midTurn`: it is read only once a step has come back. */
  asked(midTurn: boolean): void {
    this.unread = true
    if (!midTurn) this.readable()
  }

  /** A quick reply answered it (shared/quick-reply.ts). */
  paid(): void {
    this.read = this.unread = false
  }

  /** Whether a message of the person still waits for words. */
  open(): boolean {
    return this.read || this.unread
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
      if (e.is_error !== true) this.read = false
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
    if (this.read && (id === undefined || id !== this.before)) {
      this.read = false
      this.answers++
      this.paidBy = id
      return true
    }
    return id !== undefined && id === this.paidBy
  }

  private readable(): void {
    if (!this.unread) return
    this.unread = false
    this.read = true
    this.before = this.saying
  }
}
