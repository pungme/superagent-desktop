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

/**
 * How much of the processed count is new. Since 2026-12-21 a turn end also records `tokensNew`
 * (fresh input, cache writes, replies); the rest of its `tokens` is the conversation re-read from
 * cache at every step, which is why "tokens processed" runs into billions (96 % cache reads on the
 * person's Mac, 2026-12-20). Only turns that carry both figures count, so the share is measured,
 * never guessed; `since` says from when.
 */
export type FreshRow = { d: number; n: number; fresh: number; ts: number }
export interface FreshTokens {
  today: number
  week: number
  month: number
  /** Share of the processed tokens that were new, over the turns that record both (0..1). */
  share: number | null
  since: number | null
}

export function freshTokens(rows: FreshRow[], today: number): FreshTokens {
  let since: number | null = null
  let all = 0
  let fresh = 0
  const sum = (from: number): number =>
    rows.reduce((t, r) => (r.d >= from && r.d <= today ? t + r.fresh : t), 0)
  for (const r of rows) {
    if (!(r.n > 0) || r.fresh < 0 || r.fresh > r.n) continue
    all += r.n
    fresh += r.fresh
    if (since === null || r.ts < since) since = r.ts
  }
  return {
    today: sum(today),
    week: sum(today - 6),
    month: sum(today - 29),
    share: all > 0 ? fresh / all : null,
    since
  }
}
