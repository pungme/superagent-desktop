/**
 * Statistics › Tokens. The renderer records a `tokens` event only for a chat a window has mounted, so
 * agents that ran without a window (Conductor agents, phone chats, sleeping agents) never reached the
 * chart: on 2026-12-01, 43 % of the turn ends since Nov 29 (1.76 B tokens) had no event. Every turn
 * end is also logged by main in `chat_events` with the same `tokens` figure, so a turn end with no
 * matching event (same project, same figure, within a few seconds) is added.
 */
export type TokenRow = { ts: number; ws: string | null; n: number }

const WINDOW_MS = 5_000

/** The events, plus the turn ends no event accounts for. Never counts one turn twice. */
export function withTurnEndTokens(events: TokenRow[], turnEnds: TokenRow[]): TokenRow[] {
  const free = new Map<string, number[]>()
  for (const e of events) {
    const k = `${e.ws ?? ''}|${e.n}`
    const a = free.get(k)
    if (a) a.push(e.ts)
    else free.set(k, [e.ts])
  }
  const out = events.slice()
  for (const t of turnEnds) {
    if (t.n <= 0) continue
    const a = free.get(`${t.ws ?? ''}|${t.n}`)
    const i = a ? a.findIndex((ts) => Math.abs(ts - t.ts) <= WINDOW_MS) : -1
    if (a && i >= 0) a.splice(i, 1)
    else out.push(t)
  }
  return out
}
