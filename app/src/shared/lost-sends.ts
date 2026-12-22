import { itemKey, type Keyed } from './transcript-merge'

/**
 * A message sent while a long conversation was still loading was wiped from the window when the saved
 * copy landed, and so never saved (2026-12-22, "i sent something and the text is gone??": a 95 MB
 * Conductor on a swapping Mac, sent 4 s after it opened). The agent got it, and main's event log kept
 * it with its pictures. These rules put such a message back, once per conversation, and only when it
 * is certain: nothing of the person's sits where it was, and what came right before and after it does.
 */

/** Hydration: the saved conversation, then what this window made while it loaded, each once. */
export function withEarly<T extends Keyed>(saved: readonly T[], early: readonly T[]): T[] {
  if (!early.length) return saved as T[]
  const have = new Set(saved.map(itemKey))
  const extra = early.filter((it) => {
    const k = itemKey(it)
    return !k || !have.has(k)
  })
  return extra.length ? [...saved, ...extra] : (saved as T[])
}

/** A message of the person's as main's log has it. */
export interface SentMessage {
  seq: number
  ts: number
  id: string
  text: string
  imageCount?: number
  replyTo?: { role: 'user' | 'assistant'; text: string }
}
/** What the log has beside it: a tool call by id, a reply by its text. Nearest first. */
export type LogMark = { tool: string } | { said: string }

/** How far back from the end a lost message is looked for: putting one in rewrites what follows it. */
export const LOST_LOOK_BACK = 5000
/** The window and main stamp one send within moments of each other. */
const SAME_SEND_MS = 60_000

type Msg = { id: string; at?: number; role: string; text?: string; system?: boolean }
const msgOf = (it: Keyed): Msg | null => (it.kind === 'msg' ? (it.msg as Msg) : null)
const squash = (s: string | undefined): string => (s ?? '').replace(/\s+/g, '')
/** Lines the app sends itself, or several messages joined into one: never put back as the person's. */
const NOT_TYPED = /^[[(]|^continue$|^Stop the background |\[The user sent this WHILE/

/** Sent messages with no trace in the saved conversation's last stretch. */
export function lostSends(items: readonly Keyed[], sent: readonly SentMessage[]): SentMessage[] {
  const recent = items.slice(-LOST_LOOK_BACK)
  const mine = recent.map(msgOf).filter((m): m is Msg => m?.role === 'user')
  const from = recent.map(msgOf).find((m) => m?.at)?.at
  if (!from) return []
  const ids = new Set(mine.map((m) => m.id))
  const out: SentMessage[] = []
  for (const s of sent) {
    if (s.ts < from || ids.has(s.id) || NOT_TYPED.test(s.text) || (!s.text && !s.imageCount)) continue
    if (mine.some((m) => m.at && Math.abs(m.at - s.ts) < SAME_SEND_MS)) continue
    // Sent twice in a moment (a retry): once is enough.
    if (out.some((o) => o.text === s.text && s.ts - o.ts < SAME_SEND_MS)) continue
    out.push(s)
  }
  return out
}

/** The conversation with a lost message back in its place, or null when its place is not certain. */
export function putBack<T extends Keyed>(
  items: readonly T[],
  lost: SentMessage,
  before: readonly LogMark[],
  after: readonly LogMark[]
): T[] | null {
  const start = Math.max(0, items.length - LOST_LOOK_BACK)
  const find = (marks: readonly LogMark[]): number => {
    for (const mark of marks)
      for (let i = items.length - 1; i >= start; i--) {
        const it = items[i]
        if ('tool' in mark) {
          if (it.kind === 'tool' && (it.tool as { id?: string }).id === mark.tool) return i
        } else {
          const m = msgOf(it)
          if (m?.role === 'assistant' && squash(m.text) === squash(mark.said)) return i
        }
      }
    return -1
  }
  const prev = find(before)
  const next = find(after)
  if (prev < 0 || next <= prev) return null
  if (items.slice(prev + 1, next).some((it) => msgOf(it)?.role === 'user')) return null
  // Right after what came before it: the thinking that answers it stays below it.
  const files = /(?:^|\n\n)Attached files:\n([\s\S]+)$/.exec(lost.text)
  const said = files ? lost.text.slice(0, files.index) : lost.text
  const names = files?.[1].split('\n').map((p) => p.split('/').pop())
  const item = {
    kind: 'msg',
    msg: {
      id: lost.id,
      at: lost.ts,
      role: 'user',
      text: names ? `${said}${said ? '\n' : ''}📎 ${names.join(' · ')}` : said,
      ...(lost.imageCount ? { imageCount: lost.imageCount } : {}),
      ...(lost.replyTo ? { replyTo: lost.replyTo } : {})
    }
  } as unknown as T
  return [...items.slice(0, prev + 1), item, ...items.slice(prev + 1)]
}
