import { wordsDb, lastChatEventSeq, onChatsCleared } from './store'
import { runCostFrom } from '../shared/keep-until-done'

const turnCosts = new Map<string, { seq: number; rows: { ts: number; costUsd: number | null }[] }>()
/**
 * List-price dollars a keep-going agent used since its run started (its turn_end costs). Its history is
 * read once and then only what came after: all of it at every check held the window ~0.5 s (2026-12-25).
 */
export function keepRunCost(chatId: string, since: number): number | null {
  const top = lastChatEventSeq(chatId)
  let seen = turnCosts.get(chatId)
  // A cleared chat starts its numbers again.
  if (!seen || top < seen.seq) seen = { seq: 0, rows: [] }
  if (top > seen.seq) {
    const rows = wordsDb(chatId)
      .prepare(
        "SELECT ts, json_extract(data, '$.costUsd') AS costUsd FROM chat_events WHERE chatId = ? AND seq > ? AND kind = 'turn_end' ORDER BY seq"
      )
      .all(chatId, seen.seq) as { ts: number; costUsd: number | null }[]
    seen = { seq: top, rows: [...seen.rows, ...rows] }
    turnCosts.set(chatId, seen)
  }
  if (!seen.rows.some((r) => typeof r.costUsd === 'number')) return null
  return runCostFrom(seen.rows, since)
}

/** An emptied chat counts from 1 again, maybe up to the number kept here before anyone looks. */
export function watchRunCosts(): void {
  onChatsCleared((chatIds) => chatIds.forEach((id) => turnCosts.delete(id)))
}
