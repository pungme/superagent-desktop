import type Database from 'better-sqlite3'
import { finishes, finishesByProject, tallyFinishes } from '../shared/finished-work'
import { extraStats, weeklySummary, type StatRow } from '../shared/stats-extra'
import { withTurnEndTokens, freshTokens, type TokenRow } from '../shared/token-sources'

/**
 * The store's reads that go through every conversation: the search, the Statistics page and storage by
 * project. Each held main for 0.3 to 2.5 s on a real store (685,000 events), so they run in a thread
 * with a read-only connection of its own (store-read-worker.ts, asked through store-reader.ts). Only
 * reads belong here, and nothing that needs the app.
 */

/**
 * Every conversation in which a word was said, by the user or the agent, most
 * recently mentioned first. Unlike searchChats this is not cut off by how
 * often a few recent chats say it: finding "the one where we talked about X"
 * has to reach the old ones too.
 */
export function chatsMentioning(db: Database.Database, word: string, limit = 300): string[] {
  const q = word.trim()
  if (!q) return []
  const rows = db
    .prepare(
      `SELECT e.chatId, MAX(e.ts) AS ts FROM chat_events e
       WHERE e.kind IN ('user', 'assistant') AND e.data LIKE ? ESCAPE '\\'
       GROUP BY e.chatId ORDER BY ts DESC LIMIT ?`
    )
    .all(`%${q.replace(/[\\%_]/g, (m) => '\\' + m)}%`, limit) as { chatId: string }[]
  return rows.map((r) => r.chatId)
}

/**
 * Messages that mention `query`, newest first — what the phone's search box
 * shows. Only what people and the agent said; tool noise stays out.
 */
export function searchChats(db: Database.Database, 
  query: string,
  limit = 30
): {
  chatId: string
  workspaceId: string
  title: string | null
  ts: number
  role: 'user' | 'assistant'
  snippet: string
}[] {
  const q = query.trim()
  if (!q) return []
  const rows = db
    .prepare(
      `SELECT e.chatId, c.workspaceId, c.title, e.ts, e.kind, e.data
       FROM chat_events e JOIN chats c ON c.id = e.chatId
       WHERE e.kind IN ('user', 'assistant') AND e.data LIKE ? ESCAPE '\\'
       ORDER BY e.ts DESC LIMIT ?`
    )
    .all(`%${q.replace(/[\\%_]/g, (m) => '\\' + m)}%`, limit * 3) as {
    chatId: string
    workspaceId: string
    title: string | null
    ts: number
    kind: 'user' | 'assistant'
    data: string
  }[]
  const out: ReturnType<typeof searchChats> = []
  const seen = new Set<string>()
  for (const r of rows) {
    let text = ''
    try {
      text = String((JSON.parse(r.data) as { text?: string }).text ?? '')
    } catch {
      continue
    }
    const at = text.toLowerCase().indexOf(q.toLowerCase())
    if (at < 0) continue
    // One hit per chat per role keeps the list a list of conversations, not lines.
    const key = r.chatId + ':' + r.kind
    if (seen.has(key)) continue
    seen.add(key)
    const start = Math.max(0, at - 40)
    const snippet =
      (start > 0 ? '…' : '') +
      text.slice(start, at + q.length + 80).replace(/\s+/g, ' ') +
      (at + q.length + 80 < text.length ? '…' : '')
    out.push({
      chatId: r.chatId,
      workspaceId: r.workspaceId,
      title: r.title,
      ts: r.ts,
      role: r.kind,
      snippet
    })
    if (out.length >= limit) break
  }
  return out
}

/**
 * Conversation storage by project, largest first — chat_events (the phone's
 * replay log) is usually the real bulk of it, not the data blob the window
 * reads, so both are summed. Attachments aren't split out here: they're keyed
 * by message id with no cheap path back to a project, and small next to a
 * long conversation's own event log.
 */
export function storageByProject(db: Database.Database): {
  workspaceId: string
  name: string
  bytes: number
  chatCount: number
}[] {
  const chatRows = db
    .prepare(
      `SELECT c.workspaceId AS workspaceId, w.name AS name, COUNT(*) AS chatCount,
              COALESCE(SUM(LENGTH(d.data)), 0) AS bytes
         FROM chats c JOIN workspaces w ON w.id = c.workspaceId
         LEFT JOIN chat_data d ON d.id = c.id
        GROUP BY c.workspaceId`
    )
    .all() as { workspaceId: string; name: string; chatCount: number; bytes: number }[]
  const eventBytes = new Map(
    (
      db
        .prepare(
          `SELECT c.workspaceId AS workspaceId, COALESCE(SUM(LENGTH(e.data)), 0) AS bytes
             FROM chat_events e JOIN chats c ON c.id = e.chatId
            GROUP BY c.workspaceId`
        )
        .all() as { workspaceId: string; bytes: number }[]
    ).map((r) => [r.workspaceId, r.bytes] as const)
  )
  return chatRows
    .map((r) => ({ ...r, bytes: r.bytes + (eventBytes.get(r.workspaceId) ?? 0) }))
    .filter((r) => r.bytes > 0)
    .sort((a, b) => b.bytes - a.bytes)
}

/**
 * Everything the dashboard shows. The events table only started filling in
 * v1.1, but chat transcripts carry per-message timestamps going back much
 * further — so turns are reconstructed from both sources. Where a day has
 * entries from both (recent sessions log each turn twice: once as an event,
 * once as a saved assistant message), the richer source wins for that day
 * rather than double-counting.
 */
export function getDashboard(db: Database.Database, rangeDays = 14): unknown {
  const range = Math.min(365, Math.max(7, Math.floor(rangeDays) || 14))
  const dayMs = 86_400_000
  const now = Date.now()
  const tzOffMs = new Date().getTimezoneOffset() * 60_000
  // The local calendar day a moment fell on, with the offset of THAT moment (a day before the clocks
  // changed was an hour off with today's offset).
  const dayOf = (ts: number): number =>
    Math.floor((ts - new Date(ts).getTimezoneOffset() * 60_000) / dayMs)

  type Entry = { ts: number; ws: string | null }
  const evEntries: Entry[] = (
    db.prepare("SELECT ts, workspaceId ws FROM events WHERE kind='turn'").all() as {
      ts: number
      ws: string | null
    }[]
  ).map((r) => ({ ts: r.ts, ws: r.ws }))

  // Backfill from transcripts: every saved assistant message is one turn.
  const msgEntries: Entry[] = []
  let totalMessages = 0
  const chatRows = db
    .prepare('SELECT d.id, c.workspaceId, d.data FROM chat_data d JOIN chats c ON c.id = d.id')
    .all() as {
    id: string
    workspaceId: string
    data: string
  }[]
  /** Chats whose messages are in their saved transcript. */
  const inTranscript = new Set<string>()
  for (const row of chatRows) {
    try {
      const items = JSON.parse(row.data) as {
        kind?: string
        msg?: { role?: string; at?: number; system?: boolean }
      }[]
      if (!Array.isArray(items)) continue
      for (const it of items) {
        if (it?.kind !== 'msg' || !it.msg || it.msg.system) continue
        totalMessages += 1
        inTranscript.add(row.id)
        if (it.msg.role === 'assistant' && typeof it.msg.at === 'number')
          msgEntries.push({ ts: it.msg.at, ws: row.workspaceId })
      }
    } catch {
      // one corrupt transcript shouldn't blank the dashboard
    }
  }
  // Most chats have no saved transcript at all (on a real Mac: 50 of 178) —
  // their conversation is only in chat_events, which the statistics never
  // read, so they showed a fraction of the messages. A user or assistant event
  // is a message, a turn_end is a turn. Only for chats the transcript did not
  // already count, so nothing is counted twice.
  const evRows = db
    .prepare(
      `SELECT e.chatId id, c.workspaceId ws, e.ts ts, e.kind kind
         FROM chat_events e JOIN chats c ON c.id = e.chatId
        WHERE e.kind IN ('user', 'assistant', 'turn_end')`
    )
    .all() as { id: string; ws: string; ts: number; kind: string }[]
  /** Each chat's last turn end — when an agent finished (shared/finished-work.ts). */
  const lastTurnEnd = new Map<string, number>()
  for (const r of evRows) {
    if (r.kind === 'turn_end' && r.ts > (lastTurnEnd.get(r.id) ?? 0)) lastTurnEnd.set(r.id, r.ts)
    if (inTranscript.has(r.id)) continue
    if (r.kind === 'turn_end') msgEntries.push({ ts: r.ts, ws: r.ws })
    else totalMessages += 1
  }

  // Per-day, keep whichever source saw more turns that day.
  const byDay = (list: Entry[]): Map<number, Entry[]> => {
    const m = new Map<number, Entry[]>()
    for (const e of list) {
      const d = dayOf(e.ts)
      const arr = m.get(d)
      if (arr) arr.push(e)
      else m.set(d, [e])
    }
    return m
  }
  const evByDay = byDay(evEntries)
  const msgByDay = byDay(msgEntries)
  const turns: Entry[] = []
  for (const d of new Set([...evByDay.keys(), ...msgByDay.keys()])) {
    const ev = evByDay.get(d) ?? []
    const msg = msgByDay.get(d) ?? []
    turns.push(...(msg.length >= ev.length ? msg : ev))
  }

  const today = dayOf(now)
  const turnDay = new Map<Entry, number>()
  for (const e of turns) turnDay.set(e, dayOf(e.ts))
  const dOf = (e: Entry): number => turnDay.get(e) as number
  const inDays = (e: Entry, from: number, to = today): boolean => dOf(e) >= from && dOf(e) <= to
  const turnsToday = turns.filter((e) => dOf(e) === today).length
  // Finished work: agents that reached Done or closed after finishing, plus board cards moved to
  // Done that no counted agent covers (shared/finished-work.ts). It used to be `task-done` events
  // only (board cards), which read 2 on a day 30 agents shipped.
  const agentRows = db
    .prepare(
      `SELECT id, conductorState state, conductorStateBy stateBy, conductorStateAt stateAt,
              conductorClosedAt closedAt, conductorReviewOf reviewOf, workspaceId ws
         FROM chats WHERE conductorParentId IS NOT NULL`
    )
    .all() as {
    id: string
    state: string | null
    stateBy: string | null
    stateAt: number | null
    closedAt: number | null
    reviewOf: string | null
    ws: string | null
  }[]
  const doneCards = db
    .prepare("SELECT chatId, updatedAt, workspaceId ws FROM cards WHERE status = 'done'")
    .all() as { chatId: string | null; updatedAt: number; ws: string | null }[]
  const allFinishes = finishes(
    agentRows.map((r) => ({
      id: r.id,
      state: r.state,
      stateAt: r.stateBy === 'agent' ? null : r.stateAt,
      closedAt: r.closedAt,
      lastTurnAt: lastTurnEnd.get(r.id) ?? null,
      reviewer: !!r.reviewOf,
      ws: r.ws
    })),
    doneCards.map((c) => ({ chatId: c.chatId, doneAt: c.updatedAt, ws: c.ws })),
    dayOf
  )
  const done = tallyFinishes(allFinishes, today, dayOf)
  const dayLabel = (d: number): string =>
    new Date((d + 1) * dayMs + tzOffMs - 1).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric'
    })
  const tasksToday = done.today.total
  const tasksTotal = done.all.total
  const finished = {
    today: done.today,
    week: done.week,
    best: done.best ? { date: dayLabel(done.best.day), total: done.best.total } : null
  }

  // Streaks over the merged turn days: current (ending today/yesterday) + longest ever.
  const days = new Set(turns.map((e) => dOf(e)))
  let streak = 0
  let cursor = today
  if (!days.has(cursor)) cursor -= 1
  while (days.has(cursor)) {
    streak += 1
    cursor -= 1
  }
  let longestStreak = 0
  const sortedDays = [...days].sort((a, b) => a - b)
  let run = 0
  for (let i = 0; i < sortedDays.length; i++) {
    run = i > 0 && sortedDays[i] === sortedDays[i - 1] + 1 ? run + 1 : 1
    if (run > longestStreak) longestStreak = run
  }

  // Token chart over the selected range — kind='tokens' events carry the
  // per-turn context+output total in n. Short ranges label weekdays; longer
  // ones label the first bar of each week with the date.
  const tokRows = withTurnEndTokens(
    (
      db.prepare("SELECT ts, workspaceId ws, n FROM events WHERE kind='tokens'").all() as TokenRow[]
    ).filter((r) => r.n > 0),
    (
      db
        .prepare(
          `SELECT e.ts ts, c.workspaceId ws, json_extract(e.data, '$.tokens') n
             FROM chat_events e JOIN chats c ON c.id = e.chatId WHERE e.kind = 'turn_end'`
        )
        .all() as { ts: number; ws: string | null; n: number | null }[]
    ).map((r) => ({ ts: r.ts, ws: r.ws, n: Number(r.n) || 0 }))
  ).map((r) => ({ ...r, d: dayOf(r.ts) }))
  const tokDays = new Map<number, number>()
  for (const r of tokRows) tokDays.set(r.d, (tokDays.get(r.d) ?? 0) + r.n)
  const tokIn = (from: number, to = today): number => {
    let t = 0
    for (const [d, n] of tokDays) if (d >= from && d <= to) t += n
    return t
  }
  const turnsPerDay = new Map<number, number>()
  for (const e of turns) turnsPerDay.set(dOf(e), (turnsPerDay.get(dOf(e)) ?? 0) + 1)
  const spark: { day: string; date: string; turns: number; tokens: number }[] = []
  for (let i = range - 1; i >= 0; i--) {
    const d = today - i
    const date = new Date((d + 1) * dayMs + tzOffMs - 1)
    const label =
      range <= 14
        ? date.toLocaleDateString(undefined, { weekday: 'narrow' })
        : date.getDay() === 1
          ? date.toLocaleDateString(undefined, { day: 'numeric', month: 'numeric' })
          : ''
    spark.push({
      day: label,
      // The label is a single letter at 14 days and blank at 90 — the tooltip
      // needs the actual day, not "S".
      date: date.toLocaleDateString(undefined, {
        weekday: 'short',
        day: 'numeric',
        month: 'short'
      }),
      turns: turnsPerDay.get(d) ?? 0,
      tokens: tokDays.get(d) ?? 0
    })
  }

  // Attention per project — 7 days and all-time.
  const wsNames = new Map(
    (db.prepare('SELECT id, name FROM workspaces').all() as { id: string; name: string }[]).map(
      (w) => [w.id, w.name]
    )
  )
  const finishedByProject = finishesByProject(allFinishes, today, 7, dayOf)
    .map((f) => ({ id: f.ws, name: wsNames.get(f.ws) ?? '', n: f.total }))
    .filter((f) => f.name)
    .slice(0, 8)
  // The Conductor cards: asks that needed the person, agent time, per finished agent, the week in a line.
  const dNow = new Date()
  const winFrom = new Date(dNow.getFullYear(), dNow.getMonth(), dNow.getDate() - 6).getTime()
  const statRows = db
    .prepare(
      `SELECT e.chatId id, c.workspaceId ws, e.ts ts,
              CASE e.kind
                WHEN 'assistant' THEN 'ask'
                WHEN 'user' THEN CASE WHEN json_extract(e.data, '$.text') LIKE '[Superagent]%'
                                        OR json_extract(e.data, '$.text') LIKE '[Conductor]%'
                                      THEN 'notice' ELSE 'person' END
                ELSE e.kind END k,
              CASE WHEN e.kind IN ('approval', 'approval_end') THEN json_extract(e.data, '$.id') END ref,
              CASE WHEN e.kind = 'approval_end' THEN json_extract(e.data, '$.outcome') END outcome,
              CASE WHEN e.kind = 'turn_end' THEN json_extract(e.data, '$.tokens') END tokens
         FROM chat_events e JOIN chats c ON c.id = e.chatId
        WHERE e.ts >= ?
          AND (e.kind IN ('user', 'turn_end', 'approval', 'approval_end')
               OR (e.kind = 'assistant' AND instr(e.data, '\`\`\`ask') > 0))
        ORDER BY e.chatId, e.seq`
    )
    .all(winFrom - 14 * dayMs) as StatRow[]
  const mainIds = new Set(
    (
      db
        .prepare('SELECT conductorChatId id FROM workspaces WHERE conductorChatId IS NOT NULL')
        .all() as { id: string }[]
    ).map((r) => r.id)
  )
  const weekAgentFinishes = allFinishes.filter(
    (f) => f.kind === 'agent' && dayOf(f.at) > today - 7 && dayOf(f.at) <= today
  )
  const extra = extraStats(statRows, winFrom, mainIds, weekAgentFinishes)
  const named = <T extends { ws: string }>(
    l: T[]
  ): (Omit<T, 'ws'> & { id: string; name: string })[] =>
    l
      .filter((x) => wsNames.has(x.ws))
      .map(({ ws, ...rest }) => ({ ...rest, id: ws, name: wsNames.get(ws) as string }))
  const finishedPerDay: { day: string; n: number }[] = []
  for (let i = 6; i >= 0; i--) {
    const d = today - i
    finishedPerDay.push({
      day: new Date((d + 1) * dayMs + tzOffMs - 1).toLocaleDateString(undefined, {
        weekday: 'narrow'
      }),
      n: allFinishes.filter((f) => dayOf(f.at) === d).length
    })
  }
  const prevWeekFinished = allFinishes.filter(
    (f) => dayOf(f.at) >= today - 13 && dayOf(f.at) <= today - 7
  ).length
  const turnsByDay = new Map<number, number>()
  for (const e of turns)
    if (inDays(e, today - 6)) turnsByDay.set(dOf(e), (turnsByDay.get(dOf(e)) ?? 0) + 1)
  let busiestWeekDay: string | null = null
  let busiestN = 0
  for (const [d, n] of turnsByDay)
    if (n > busiestN) {
      busiestN = n
      busiestWeekDay = new Date(d * dayMs + dayMs / 2).toLocaleDateString(undefined, {
        weekday: 'long',
        timeZone: 'UTC'
      })
    }
  const conductor = {
    needed: { ...extra.needed, byProject: named(extra.needed.byProject).slice(0, 5) },
    agentTime: { ...extra.agentTime, byProject: named(extra.agentTime.byProject).slice(0, 5) },
    perFinished: extra.perFinished,
    finishedPerDay,
    summary: weeklySummary({
      finishedWeek: done.week.total,
      finishedPrevWeek: prevWeekFinished,
      topProject: finishedByProject[0]
        ? { name: finishedByProject[0].name, n: finishedByProject[0].n }
        : null,
      asks: extra.needed.count,
      within15: extra.needed.within15,
      answered: extra.needed.answered,
      busiestDay: busiestWeekDay
    })
  }
  const tally = (list: Entry[]): { id: string; name: string; turns: number }[] => {
    const m = new Map<string, number>()
    for (const e of list) if (e.ws && wsNames.get(e.ws)) m.set(e.ws, (m.get(e.ws) ?? 0) + 1)
    return [...m.entries()]
      .map(([id, n]) => ({ id, name: wsNames.get(id) as string, turns: n }))
      .sort((a, b) => b.turns - a.turns)
  }
  const attention = tally(turns.filter((e) => inDays(e, today - 6))).slice(0, 8)
  const attentionAll = tally(turns).slice(0, 5)

  // Busiest hours (turns by hour-of-day, last 30 days).
  const hours = new Array<number>(24).fill(0)
  for (const e of turns) {
    if (inDays(e, today - 29)) hours[new Date(e.ts).getHours()] += 1
  }

  // Busiest single day ever.
  let busiestDay: { date: string; turns: number } | null = null
  for (const d of days) {
    const n = turnsPerDay.get(d) ?? 0
    if (!busiestDay || n > busiestDay.turns)
      busiestDay = {
        date: new Date((d + 1) * dayMs + tzOffMs - 1).toLocaleDateString(undefined, {
          month: 'short',
          day: 'numeric'
        }),
        turns: n
      }
  }

  const tokensTotal = tokIn(-Infinity, Infinity)
  const tokens = {
    today: tokIn(today, today),
    week: tokIn(today - 6),
    month: tokIn(today - 29)
  }

  // The new part of those tokens (turn ends since 2026-12-21 record it beside the total).
  const tokensFresh = freshTokens(
    (
      db
        .prepare(
          `SELECT ts, json_extract(data, '$.tokens') n, json_extract(data, '$.tokensNew') fresh
             FROM chat_events WHERE kind = 'turn_end' AND json_extract(data, '$.tokensNew') IS NOT NULL`
        )
        .all() as { ts: number; n: number | null; fresh: number | null }[]
    ).map((r) => ({ ts: r.ts, d: dayOf(r.ts), n: Number(r.n) || 0, fresh: Number(r.fresh) || 0 })),
    today
  )

  // Week-over-week momentum: this 7 days vs the 7 before.
  // Whole calendar days like "Finished · N in 7 days": today and the six before, against the seven before.
  const turnsWeek = turns.filter((e) => inDays(e, today - 6)).length
  const turnsPrevWeek = turns.filter((e) => inDays(e, today - 13, today - 7)).length
  const trends = {
    turnsWeek,
    turnsPrevWeek,
    tokensWeek: tokens.week,
    tokensPrevWeek: tokIn(today - 13, today - 7)
  }

  // Weekly rhythm: average turns per weekday over the last 8 weeks (Mon-first).
  const weekday = new Array<number>(7).fill(0)
  for (const e of turns) {
    if (inDays(e, today - 55)) weekday[(new Date(e.ts).getDay() + 6) % 7] += 1
  }
  const weekdayAvg = weekday.map((n) => Math.round((n / 8) * 10) / 10)

  // Where the tokens went: per project, last 30 days.
  const tokByWs = new Map<string, number>()
  for (const r of tokRows)
    if (r.ws && r.d >= today - 29 && wsNames.has(r.ws))
      tokByWs.set(r.ws, (tokByWs.get(r.ws) ?? 0) + r.n)
  const tokensByProject = [...tokByWs.entries()]
    .map(([id, tokens]) => ({ id, name: wsNames.get(id) as string, tokens }))
    .filter((r) => r.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens)
    .slice(0, 6)
  const chatCount = (db.prepare('SELECT COUNT(*) n FROM chats').get() as { n: number }).n
  const projectCount = (db.prepare('SELECT COUNT(*) n FROM workspaces').get() as { n: number }).n

  // Average turns per active day over the last 30.
  const recentDays = sortedDays.filter((d) => d > today - 30)
  const recentTurns = turns.filter((e) => inDays(e, today - 29)).length
  const avgTurns30 = recentDays.length ? Math.round((recentTurns / recentDays.length) * 10) / 10 : 0

  // reduce, not Math.min(...spread) — a years-deep transcript history can
  // exceed the engine's argument limit and throw.
  const firstTs = turns.length ? turns.reduce((m, e) => (e.ts < m ? e.ts : m), Infinity) : null

  return {
    turnsToday,
    tasksToday,
    finished,
    finishedByProject,
    conductor,
    streak,
    longestStreak,
    spark,
    attention,
    attentionAll,
    hours,
    busiestDay,
    avgTurns30,
    activeDays30: recentDays.length,
    firstTs,
    tokens,
    tokensFresh,
    trends,
    weekdayAvg,
    tokensByProject,
    avgMsgsPerChat: chatCount ? Math.round(totalMessages / chatCount) : 0,
    totals: {
      turns: turns.length,
      tasks: tasksTotal,
      chats: chatCount,
      projects: projectCount,
      messages: totalMessages,
      tokens: tokensTotal
    }
  }
}

/** What the thread can be asked for, by name. */
export const READS = { chatsMentioning, searchChats, storageByProject, getDashboard }
export type ReadName = keyof typeof READS
type Tail<T> = T extends [unknown, ...infer R] ? R : never
export type ReadArgs<N extends ReadName> = Tail<Parameters<(typeof READS)[N]>>
export type ReadResult<N extends ReadName> = ReturnType<(typeof READS)[N]>

export function runRead<N extends ReadName>(
  db: Database.Database,
  name: N,
  args: ReadArgs<N>
): ReadResult<N> {
  return (READS[name] as (d: Database.Database, ...a: unknown[]) => ReadResult<N>)(db, ...args)
}
