/**
 * A read of a chat's last events, kept until that chat gets a new event (`touch`), its project is
 * cleared (`touchAll`) or `keepMs` passes. Pure: store.ts calls `touch` from every write to chat_events.
 * Why: the Conductor asks for every agent's tail every few seconds; with 65 agents re-scanning each
 * log was 1.6 s of every 3.3 s of main's CPU on the person's Mac (2026-12-16).
 */
export class TailCache<T> {
  private version = new Map<string, number>()
  private epoch = 0
  private cache = new Map<string, { v: number; epoch: number; at: number; rows: T[] }>()
  constructor(
    private keepMs = 60_000,
    private max = 2000,
    private now: () => number = Date.now
  ) {}
  touch(chatId: string): void {
    this.version.set(chatId, (this.version.get(chatId) ?? 0) + 1)
  }
  touchAll(): void {
    this.epoch++
  }
  /** A copy each time: callers may reverse or splice what they get. */
  get(key: string, chatId: string, read: () => T[]): T[] {
    const v = this.version.get(chatId) ?? 0
    const t = this.now()
    const hit = this.cache.get(key)
    if (hit && hit.v === v && hit.epoch === this.epoch && t - hit.at < this.keepMs) return hit.rows.slice()
    const rows = read()
    if (this.cache.size >= this.max) this.cache.clear()
    this.cache.set(key, { v, epoch: this.epoch, at: t, rows })
    return rows.slice()
  }
}
