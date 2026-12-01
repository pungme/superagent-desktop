/**
 * Settings › Statistics, the Conductor's extra cards: "You were needed", "Agent time", "Per finished
 * agent" and the weekly sentence. Pure: main hands in the rows (store.ts getDashboard) and the finishes
 * of shared/finished-work.ts, so every rule here is unit-tested.
 *
 * What is counted, in words (the cards say the same):
 * - An ask is an ask block in an agent's reply, or a permission request the person answered (Allow or
 *   Deny; an expired one was never answered and is left out). Main's own asks are left out: it relays
 *   the agents' questions word for word, so they would count twice.
 * - A wait is the time until the person's next message in that chat (an ask block) or until the
 *   request was answered (a permission). Notices (`[Superagent]…`, `[Conductor]…`) are not the person.
 *   Asks still open count as asked but have no wait.
 * - Agent work is the time from a message to the end of the turn it started, every chat, a turn cut at
 *   3 hours (a Mac that slept mid-turn is not 12 hours of work).
 * - Time to Done runs from the last message the person (or the Conductor's brief) sent the agent to
 *   the moment it finished.
 */
import type { Finish } from './finished-work'

export type StatRow = {
  /** The chat. */
  id: string
  ws: string | null
  ts: number
  k: 'ask' | 'person' | 'notice' | 'turn_end' | 'approval' | 'approval_end'
  /** A permission request's id (approval, approval_end). */
  ref?: string | null
  outcome?: string | null
  tokens?: number | null
}

export type NeededStats = {
  count: number
  answered: number
  medianWaitMs: number
  longestWaitMs: number
  /** Share of answered ones that were answered within 15 minutes, 0-100. */
  within15: number
  byProject: { ws: string; n: number }[]
}

export type AgentTimeStats = {
  hours: number
  byProject: { ws: string; hours: number }[]
  /** Agents that finished with a known start. */
  n: number
  medianToDoneMs: number
  longestToDoneMs: number
}

export type PerFinished = {
  n: number
  tokensPer: number
  medianTurns: number
}

export type ExtraStats = {
  needed: NeededStats
  agentTime: AgentTimeStats
  perFinished: PerFinished
}

export const MAX_TURN_MS = 3 * 3_600_000
const FIFTEEN_MIN = 15 * 60_000

const median = (a: number[]): number => {
  if (!a.length) return 0
  const s = [...a].sort((x, y) => x - y)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2)
}

const tally = (m: Map<string, number>): { ws: string; n: number }[] =>
  [...m.entries()]
    .map(([ws, n]) => ({ ws, n }))
    .sort((a, b) => b.n - a.n || a.ws.localeCompare(b.ws))

/**
 * `rows`: ordered by chat, then by time inside each chat. `from`: the start of the window (ms).
 * `mains`: the Conductors' Main chats. `agentFinishes`: agent finishes (not board cards) in the window.
 */
export function extraStats(
  rows: StatRow[],
  from: number,
  mains: Set<string>,
  agentFinishes: Finish[]
): ExtraStats {
  const askWaits: number[] = []
  let asks = 0
  const askBy = new Map<string, number>()
  const hoursBy = new Map<string, number>()
  let workMs = 0
  const lastPerson = new Map<string, { ts: number; turnsBefore: number }[]>()
  const tokensIn = new Map<string, number>()
  const turnEnds = new Map<string, number[]>()

  const addAsk = (ws: string | null, wait: number | null): void => {
    asks += 1
    if (ws) askBy.set(ws, (askBy.get(ws) ?? 0) + 1)
    if (wait != null && wait >= 0) askWaits.push(wait)
  }

  let i = 0
  while (i < rows.length) {
    let j = i
    while (j < rows.length && rows[j].id === rows[i].id) j++
    const chat = rows.slice(i, j)
    i = j
    const isMain = mains.has(chat[0].id)
    let openAsk: StatRow | null = null
    const pending = new Map<string, StatRow>()
    let turnStart: number | null = null
    const persons: number[] = []
    const ends: number[] = []
    for (const r of chat) {
      if (r.k === 'ask') {
        if (!isMain) {
          // A newer ask while one is open: the older one was never answered on its own.
          if (openAsk && openAsk.ts >= from) addAsk(openAsk.ws, null)
          openAsk = r
        }
      } else if (r.k === 'person' || r.k === 'notice') {
        if (r.k === 'person') {
          persons.push(r.ts)
          if (openAsk) {
            if (openAsk.ts >= from) addAsk(openAsk.ws, r.ts - openAsk.ts)
            openAsk = null
          }
        }
        if (turnStart == null) turnStart = r.ts
      } else if (r.k === 'turn_end') {
        ends.push(r.ts)
        if (r.ts >= from) tokensIn.set(r.id, (tokensIn.get(r.id) ?? 0) + (Number(r.tokens) || 0))
        if (turnStart != null) {
          const d = r.ts - turnStart
          if (d > 0 && r.ts >= from) {
            const ms = Math.min(d, MAX_TURN_MS)
            workMs += ms
            if (r.ws) hoursBy.set(r.ws, (hoursBy.get(r.ws) ?? 0) + ms)
          }
          turnStart = null
        }
      } else if (r.k === 'approval' && r.ref) {
        pending.set(r.ref, r)
      } else if (r.k === 'approval_end' && r.ref) {
        const p = pending.get(r.ref)
        pending.delete(r.ref)
        if (p && p.ts >= from && (r.outcome === 'approved' || r.outcome === 'denied'))
          addAsk(p.ws, r.ts - p.ts)
      }
    }
    if (openAsk && openAsk.ts >= from) addAsk(openAsk.ws, null)
    lastPerson.set(
      chat[0].id,
      persons.map((ts) => ({ ts, turnsBefore: ends.filter((e) => e <= ts).length }))
    )
    turnEnds.set(chat[0].id, ends)
  }

  // Time to Done and turns to Done, per agent that finished in the window.
  const toDone: number[] = []
  const turnsTo: number[] = []
  let tokens = 0
  let measured = 0
  for (const f of agentFinishes) {
    tokens += tokensIn.get(f.id) ?? 0
    const ps = lastPerson.get(f.id) ?? []
    let start: { ts: number; turnsBefore: number } | undefined
    for (const p of ps) if (p.ts <= f.at) start = p
    if (!start) continue
    measured += 1
    toDone.push(f.at - start.ts)
    turnsTo.push(Math.max(1, (turnEnds.get(f.id) ?? []).filter((e) => e <= f.at).length - start.turnsBefore))
  }

  const answered = askWaits.length
  return {
    needed: {
      count: asks,
      answered,
      medianWaitMs: median(askWaits),
      longestWaitMs: askWaits.reduce((m, w) => Math.max(m, w), 0),
      within15: answered ? Math.round((askWaits.filter((w) => w <= FIFTEEN_MIN).length / answered) * 100) : 0,
      byProject: tally(askBy)
    },
    agentTime: {
      hours: workMs / 3_600_000,
      byProject: tally(hoursBy).map((t) => ({ ws: t.ws, hours: t.n / 3_600_000 })),
      n: measured,
      medianToDoneMs: median(toDone),
      longestToDoneMs: toDone.reduce((m, w) => Math.max(m, w), 0)
    },
    perFinished: {
      n: agentFinishes.length,
      tokensPer: agentFinishes.length ? Math.round(tokens / agentFinishes.length) : 0,
      medianTurns: median(turnsTo)
    }
  }
}

/** "38 min", "6 h 10 min", "2 d 3 h": the biggest two units, nothing for zero. */
export function fmtSpan(ms: number): string {
  const min = Math.round(ms / 60_000)
  if (min < 1) return ms > 0 ? '<1 min' : '0 min'
  if (min < 60) return `${min} min`
  const h = Math.floor(min / 60)
  if (h < 24) return min % 60 ? `${h} h ${min % 60} min` : `${h} h`
  const d = Math.floor(h / 24)
  return h % 24 ? `${d} d ${h % 24} h` : `${d} d`
}

/** One calm paragraph about the week, from the numbers on the page. Clauses with no data are left out. */
export function weeklySummary(i: {
  finishedWeek: number
  finishedPrevWeek: number
  topProject: { name: string; n: number } | null
  asks: number
  within15: number
  answered: number
  busiestDay: string | null
}): string {
  if (i.finishedWeek === 0 && i.asks === 0) return ''
  const out: string[] = []
  if (i.finishedWeek > 0) {
    let s = `${i.finishedWeek} finished in 7 days`
    if (i.finishedPrevWeek > 0) {
      const pct = Math.round(((i.finishedWeek - i.finishedPrevWeek) / i.finishedPrevWeek) * 100)
      s += pct === 0 ? ', the same as the week before' : `, ${pct > 0 ? 'up' : 'down'} ${Math.abs(pct)}% on the week before`
    }
    out.push(`${s}.`)
    if (i.topProject && i.topProject.n > 0) out.push(`${i.topProject.name} led with ${i.topProject.n}.`)
  }
  if (i.asks > 0) {
    let s = `You were asked ${i.asks} ${i.asks === 1 ? 'time' : 'times'}`
    if (i.answered > 0) s += `, and ${i.within15}% of the answers came within 15 minutes`
    out.push(`${s}.`)
  }
  if (i.busiestDay) out.push(`Busiest day: ${i.busiestDay}.`)
  return out.join(' ')
}
