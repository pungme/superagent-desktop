import { itemKey, type Keyed } from './transcript-merge'

/**
 * A message sent while a long conversation was still loading was wiped from the window when the saved
 * copy landed, and so never saved (2026-12-22, "i sent something and the text is gone??": a 95 MB
 * Conductor on a swapping Mac, sent 4 s after it opened). The agent got it, and main's event log kept
 * it with its pictures. These rules put such a message back, once per conversation, and only when it
 * is certain: its words are nowhere in the conversation, the log has them once, nothing of the person's
 * sits where it was, and what came right before and after it does. The log alone proves nothing: the app
 * sends a message again by itself (another account, a restart) and logs it under a new id and time, so
 * going by time put back 7 copies for 1 real loss on the person's data. Unsure: nothing goes back.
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

/** A sent message's words the way the chat draws them: attached files by name. */
function shown(text: string): string {
  const files = /(?:^|\n\n)Attached files:\n([\s\S]+)$/.exec(text)
  if (!files) return text
  const said = text.slice(0, files.index)
  const names = files[1].split('\n').map((p) => p.split('/').pop())
  return `${said}${said ? '\n' : ''}📎 ${names.join(' · ')}`
}

/** What the person's own messages in a conversation say, spacing aside. */
const wordsIn = (items: readonly Keyed[]): string[] =>
  items.flatMap((it) => {
    const m = msgOf(it)
    return m?.role === 'user' ? [squash(m.text)].filter(Boolean) : []
  })

/**
 * The conversation has these words from the person already: as a message, inside a longer one (a quoted
 * reply, several sent as one), or as one of the messages this one joins.
 */
function alreadySaid(words: readonly string[], text: string): boolean {
  const all = squash(shown(text))
  const parts = new Set(shown(text).split('\n').map(squash).filter(Boolean))
  return words.some((w) => w.includes(all) || parts.has(w))
}

/** Sent messages whose words are nowhere in the saved conversation. */
export function lostSends(items: readonly Keyed[], sent: readonly SentMessage[]): SentMessage[] {
  const msgs = items.map(msgOf)
  const from = msgs.slice(-LOST_LOOK_BACK).find((m) => m?.at)?.at
  if (!from) return []
  let words: string[] | undefined
  const times = new Map<string, number>()
  for (const s of sent) times.set(squash(s.text), (times.get(squash(s.text)) ?? 0) + 1)
  return sent.filter((s) => {
    // Times first: they settle nearly every message, and reading the whole conversation is slow.
    if (s.ts < from) return false
    if (msgs.some((m) => m?.role === 'user' && m.at && Math.abs(m.at - s.ts) < SAME_SEND_MS)) return false
    const key = squash(s.text)
    // A picture with no words cannot be told from one already there; words logged twice were resent.
    if (!key || times.get(key) !== 1) return false
    return !NOT_TYPED.test(s.text) && !alreadySaid((words ??= wordsIn(items)), s.text)
  })
}

/** The conversation with a lost message back in its place, or null when its place is not certain. */
export function putBack<T extends Keyed>(
  items: readonly T[],
  lost: SentMessage,
  before: readonly LogMark[],
  after: readonly LogMark[]
): T[] | null {
  // Asked again here: the window may hold more by now than what was loaded.
  if (alreadySaid(wordsIn(items), lost.text)) return null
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
  const item = {
    kind: 'msg',
    msg: {
      id: lost.id,
      at: lost.ts,
      role: 'user',
      text: shown(lost.text),
      ...(lost.imageCount ? { imageCount: lost.imageCount } : {}),
      ...(lost.replyTo ? { replyTo: lost.replyTo } : {})
    }
  } as unknown as T
  return [...items.slice(0, prev + 1), item, ...items.slice(prev + 1)]
}
