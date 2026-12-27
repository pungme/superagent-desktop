/**
 * The newest events of each chat, kept in memory and kept current. Pure: store.ts hands in the reads
 * and calls `append` for every event it writes.
 *
 * Why (2026-12-25, "Performance is still a problem in general"): the Conductor's sweeps, the asks and
 * the agents list ask for every agent's tail every few seconds. The first cache dropped a tail on ANY
 * event of its chat (nine in ten are tool calls, which change no text) and after a minute, and kept one
 * copy per length asked for, so each 30 s sweep read every open agent's log again, synchronously. A
 * chat's rows lie scattered over a 400 MB table: with the file cache cold (a Mac short of memory) that
 * is ~0.5 s for 99 agents, and main, so the whole window, stood still for up to 0.8 s.
 *
 * Now a tail is read once. A new event is added to it, and before each use the chat's highest seq is
 * compared (an index lookup, ~6 µs), so a chat that was cleared, deleted or written some other way is
 * read again.
 */
export interface TailRow {
  seq: number
  kind: string
  data: string
}

export interface TailFamily<T> {
  /** The rows of this family with the highest seq, at most `n`, newest first (the SQL). */
  read: (chatId: string, n: number) => T[]
  /** Would `read` return this row? Must say the same as the SQL. */
  has: (row: T) => boolean
  /** What callers get, made from the rows oldest first. Must not change its input. */
  shape?: (rows: T[]) => T[]
}

interface Entry<T> {
  /** Oldest first. */
  rows: T[]
  /** How many were asked for; fewer rows than this means the chat has no more. */
  n: number
  /** Every row up to `n` is here because the chat has no more. */
  whole: boolean
  /** The chat's highest seq (of any kind) these rows are current for. */
  seq: number
  shaped: Map<number, T[]>
}

/** Rows a tail may grow past what was asked for before the oldest go. */
const SLACK = 100

export class EventTails<T extends TailRow> {
  private kept = new Map<string, Map<string, Entry<T>>>()
  constructor(
    private families: Record<string, TailFamily<T>>,
    /** The chat's highest seq in the store, 0 when it has no events. */
    private lastSeq: (chatId: string) => number,
    /**
     * More than a person's agents, open and closed: a list is walked from end to end, so with one chat
     * too few for it each walk throws out what the next needs and nothing is ever kept (421 agents in
     * one project met 400 on 2026-12-25). Most entries are a closed agent's last few words.
     */
    private maxChats = 3000
  ) {}

  /** One event was written (after it is in the store). */
  append(chatId: string, row: T): void {
    const chat = this.kept.get(chatId)
    if (!chat) return
    for (const [family, e] of chat) {
      // Not the very next event: something was missed, so the next use reads it again.
      if (row.seq !== e.seq + 1) {
        chat.delete(family)
        continue
      }
      e.seq = row.seq
      if (!this.families[family].has(row)) continue
      e.rows.push(row)
      if (e.rows.length > e.n + SLACK) {
        e.rows = e.rows.slice(-e.n)
        e.whole = false
      }
      e.shaped.clear()
    }
  }

  forget(chatId: string): void {
    this.kept.delete(chatId)
  }
  forgetAll(): void {
    this.kept.clear()
  }

  /** Like `get`, for a caller that keeps what it makes of the rows: a chat not held here stays so. */
  glance(family: string, chatId: string, n: number): T[] {
    if (this.kept.get(chatId)?.has(family)) return this.get(family, chatId, n)
    const f = this.families[family]
    const rows = f.read(chatId, n).reverse()
    return f.shape ? f.shape(rows) : rows
  }

  /** The last `n` rows of a family, oldest first. A copy each time: callers may reverse or splice it. */
  get(family: string, chatId: string, n: number): T[] {
    const f = this.families[family]
    const seq = this.lastSeq(chatId)
    let chat = this.kept.get(chatId)
    let e = chat?.get(family)
    if (!e || e.seq !== seq || (!e.whole && e.rows.length < n)) {
      const want = Math.max(n, e?.n ?? 0)
      const rows = f.read(chatId, want).reverse()
      e = { rows, n: want, whole: rows.length < want, seq, shaped: new Map() }
      if (!chat) chat = new Map()
      chat.set(family, e)
    }
    // Used last goes last, so the chat dropped for room is the one not asked for the longest.
    this.kept.delete(chatId)
    this.kept.set(chatId, chat!)
    if (this.kept.size > this.maxChats) this.kept.delete(this.kept.keys().next().value!)
    let out = e.shaped.get(n)
    if (!out) {
      const last = n > 0 ? e.rows.slice(-n) : []
      out = f.shape ? f.shape(last) : last
      e.shaped.set(n, out)
    }
    return out.slice()
  }
}
