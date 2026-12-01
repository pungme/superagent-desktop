/**
 * What Settings › Statistics counts as finished work ("Finished today", the 7-day and best-day figures
 * beside it, the all-time total). One definition so the numbers agree with each other and with the
 * agents list.
 *
 * Until 2026-12-01 the tile counted `task-done` events: a board card moved to Done (and a to-do step
 * ticked in an open window). On a day when 30-odd agents shipped work it read "2".
 *
 * Now a piece of finished work is:
 * - an agent (a Conductor worker) at Done: the strict Done of the agents list (its own DONE report,
 *   judged at its turn end, or marked done by the person / the Conductor), finished at its mark's time,
 *   else its last turn end;
 * - an agent closed after it finished: Ready to check when it was closed, or a reviewer whose review
 *   is over (closed with nothing pending from the person); finished at its last turn end;
 * - a board card moved to Done, unless the agent that did it is counted the same day (one piece of
 *   work, counted once).
 * An agent counts once, on the day it last finished. Closed agents that never finished (the person
 * closed them midway) and Main chats do not count.
 */

export type FinishAgent = {
  id: string
  /** Its saved state (chats.conductorState): done, ready, waiting, idle, needs-you, later… */
  state: string | null
  /** When a person / the Conductor set the state by hand (ms), else null. */
  stateAt: number | null
  closedAt: number | null
  /** Its last turn end (ms), null when it never finished a turn. */
  lastTurnAt: number | null
  /** A reviewer row (conductorReviewOf set). */
  reviewer: boolean
  /** The project it belongs to (for the per-project list). */
  ws?: string | null
}

export type FinishCard = { chatId: string | null; doneAt: number; ws?: string | null }

export type Finish = { kind: 'agent' | 'board'; at: number; id: string; ws?: string | null }

/** When this agent finished its task, or null when it has not (or we cannot tell). */
export function agentFinishedAt(a: FinishAgent): number | null {
  if (a.state === 'done') return a.stateAt ?? a.lastTurnAt ?? a.closedAt
  if (a.closedAt == null) return null
  if (a.state === 'ready') return a.lastTurnAt ?? a.closedAt
  if (a.reviewer && a.state !== 'needs-you' && a.state !== 'working')
    return a.lastTurnAt ?? a.closedAt
  return null
}

/** Every finish, agents first, cards that an agent counted the same day dropped. */
export function finishes(
  agents: FinishAgent[],
  cards: FinishCard[],
  dayOf: (ts: number) => number
): Finish[] {
  const out: Finish[] = []
  const agentDay = new Map<string, number>()
  for (const a of agents) {
    const at = agentFinishedAt(a)
    if (at == null) continue
    out.push({ kind: 'agent', at, id: a.id, ws: a.ws })
    agentDay.set(a.id, dayOf(at))
  }
  cards.forEach((c, i) => {
    if (c.chatId && agentDay.get(c.chatId) === dayOf(c.doneAt)) return
    out.push({ kind: 'board', at: c.doneAt, id: c.chatId ?? `card${i}`, ws: c.ws })
  })
  return out
}

export type FinishTally = { total: number; agents: number; board: number }

const empty = (): FinishTally => ({ total: 0, agents: 0, board: 0 })

function add(t: FinishTally, f: Finish): void {
  t.total += 1
  if (f.kind === 'agent') t.agents += 1
  else t.board += 1
}

/** Today, the last 7 days (today included), the best day ever, and all time. */
export function tallyFinishes(
  list: Finish[],
  today: number,
  dayOf: (ts: number) => number
): {
  today: FinishTally
  week: FinishTally
  best: { day: number; total: number } | null
  all: FinishTally
} {
  const t = empty()
  const w = empty()
  const all = empty()
  const perDay = new Map<number, number>()
  for (const f of list) {
    const d = dayOf(f.at)
    add(all, f)
    if (d === today) add(t, f)
    if (d > today - 7 && d <= today) add(w, f)
    perDay.set(d, (perDay.get(d) ?? 0) + 1)
  }
  let best: { day: number; total: number } | null = null
  for (const [day, total] of perDay)
    if (!best || total > best.total || (total === best.total && day > best.day))
      best = { day, total }
  return { today: t, week: w, best, all }
}

/** "14 agents · 2 board items" — the tile's hover line. */
export function finishBreakdown(t: FinishTally): string {
  const parts = [`${t.agents} ${t.agents === 1 ? 'agent' : 'agents'}`]
  if (t.board) parts.push(`${t.board} board ${t.board === 1 ? 'item' : 'items'}`)
  return parts.join(' · ')
}

/** Finished work per project over the last `days` days (today included), most first. */
export function finishesByProject(
  list: Finish[],
  today: number,
  days: number,
  dayOf: (ts: number) => number
): { ws: string; total: number }[] {
  const m = new Map<string, number>()
  for (const f of list) {
    const d = dayOf(f.at)
    if (!f.ws || d > today || d <= today - days) continue
    m.set(f.ws, (m.get(f.ws) ?? 0) + 1)
  }
  return [...m.entries()]
    .map(([ws, total]) => ({ ws, total }))
    .sort((a, b) => b.total - a.total || a.ws.localeCompare(b.ws))
}
