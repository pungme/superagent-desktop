import type Database from 'better-sqlite3'
import { isSystemNotice } from '../shared/system-notice'

/**
 * Pins and "Edit & resend" from a phone, on the saved conversation. Runs in the persistence worker.
 *
 * The phone knows a message by its number in the event log; the window's saved copy has ids of its own
 * for what the agent said (and, in older chats, for what the person sent). So the two are matched by
 * id where they agree, else by the words, and by which one it is counted from the end when the same
 * words were said more than once.
 */
type Role = 'user' | 'assistant'
interface Msg {
  id: string
  role: Role
  text?: string
  at?: number
  system?: boolean
  source?: string
  via?: string
  pinned?: boolean
}
interface Hit {
  position: number
  item: { kind: string; msg: Msg }
}
interface Said {
  seq: number
  role: Role
  id: string
  text: string
}
export interface Pin {
  /** The saved message's own id: what unpinning names. */
  id: string
  role: Role
  text: string
  at?: number
  /** Its number in the log; absent when the log does not have it (the phone cannot go there then). */
  seq?: number
}

const PIN_TEXT = 600
const squash = (s: string | undefined): string => (s ?? '').replace(/\s+/g, '')
/** A piece of the words as they stand inside the stored JSON, to let SQLite skip the rest. */
function fragment(text: string): string {
  // Whole characters: half an emoji is found nowhere.
  const first = Array.from(text.trim().split('\n')[0]).slice(0, 40).join('')
  return JSON.stringify(first).slice(1, -1)
}

export class TranscriptMarks {
  constructor(
    private db: Database.Database,
    private log: Database.Database
  ) {}

  private said(chatId: string, seq: number): Said | null {
    const r = this.log
      .prepare(
        "SELECT seq, kind, data FROM chat_events WHERE chatId=? AND seq=? AND kind IN ('assistant','user')"
      )
      .get(chatId, seq) as { seq: number; kind: Role; data: string } | undefined
    if (!r) return null
    const d = JSON.parse(r.data) as { id?: string; text?: string }
    return { seq: r.seq, role: r.kind, id: d.id ?? '', text: d.text ?? '' }
  }

  /** The log's messages with these words, newest first. */
  private alike(chatId: string, role: Role, text: string): number[] {
    const want = squash(text)
    const rows = this.log
      .prepare(
        `SELECT seq, data FROM chat_events WHERE chatId=? AND kind=? AND kind IN ('assistant', 'user')
          AND instr(data, ?) > 0 ORDER BY seq DESC`
      )
      .all(chatId, role, fragment(text)) as { seq: number; data: string }[]
    return rows
      .filter((r) => squash((JSON.parse(r.data) as { text?: string }).text) === want)
      .map((r) => r.seq)
  }

  /** The saved messages with these words, newest first. */
  private items(chatId: string, role: Role, text: string): Hit[] {
    const want = squash(text)
    const rows = this.db
      .prepare(
        'SELECT position, data FROM transcript_items WHERE chatId=? AND instr(data, ?) > 0 ORDER BY position DESC'
      )
      .all(chatId, fragment(text)) as { position: number; data: string }[]
    return rows.flatMap((r) => {
      const item = JSON.parse(r.data) as { kind: string; msg: Msg }
      const ok = item.kind === 'msg' && item.msg.role === role && squash(item.msg.text) === want
      return ok ? [{ position: r.position, item }] : []
    })
  }

  /** The saved message with this id. */
  private byId(chatId: string, id: string): Hit | null {
    const rows = this.db
      .prepare(
        'SELECT position, data FROM transcript_items WHERE chatId=? AND instr(data, ?) > 0 ORDER BY position DESC'
      )
      .all(chatId, JSON.stringify(id)) as { position: number; data: string }[]
    for (const r of rows) {
      const item = JSON.parse(r.data) as { kind: string; msg: Msg }
      if (item.kind === 'msg' && item.msg.id === id) return { position: r.position, item }
    }
    return null
  }

  private find(chatId: string, e: Said): Hit | null {
    const byId = e.id ? this.byId(chatId, e.id) : null
    if (byId) return byId
    const same = this.items(chatId, e.role, e.text)
    if (same.length <= 1) return same[0] ?? null
    return same[this.alike(chatId, e.role, e.text).indexOf(e.seq)] ?? null
  }

  pins(chatId: string): Pin[] {
    const rows = this.db
      .prepare(
        `SELECT data FROM transcript_items WHERE chatId=? AND instr(data, '"pinned":true') > 0 ORDER BY position`
      )
      .all(chatId) as { data: string }[]
    return rows.flatMap((r) => {
      const { kind, msg } = JSON.parse(r.data) as { kind: string; msg: Msg }
      if (kind !== 'msg' || !msg.pinned) return []
      const text = msg.text ?? ''
      const same = this.items(chatId, msg.role, text)
      const seq = this.alike(chatId, msg.role, text)[
        same.findIndex((s) => s.item.msg.id === msg.id)
      ]
      return [
        {
          id: msg.id,
          role: msg.role,
          text: text.length > PIN_TEXT ? `${text.slice(0, PIN_TEXT)}…` : text,
          ...(msg.at ? { at: msg.at } : {}),
          ...(seq ? { seq } : {})
        }
      ]
    })
  }

  /** Pin or unpin, by its number in the log or its own id. The id of the message, null when it is not there. */
  pin(chatId: string, which: { seq?: number; id?: string }, on: boolean): string | null {
    const e = which.seq ? this.said(chatId, which.seq) : null
    const hit = which.id ? this.byId(chatId, which.id) : e && this.find(chatId, e)
    if (!hit) return null
    if (!!hit.item.msg.pinned === on) return hit.item.msg.id
    hit.item.msg.pinned = on
    this.db
      .transaction(() => {
        this.db
          .prepare('UPDATE transcript_items SET data=? WHERE chatId=? AND position=?')
          .run(JSON.stringify(hit.item), chatId, hit.position)
        this.touch(chatId)
      })
      .immediate()
    return hit.item.msg.id
  }

  /**
   * What the window's Edit does: the person's last message and everything after it go. Only when the
   * saved conversation's last message of theirs IS the one the phone shows, and nobody wrote in the
   * chat since that was checked (a message numbered `to` or later); else nothing is touched.
   */
  cut(
    chatId: string,
    { seq, to }: { seq: number; to: number }
  ): { id: string; removed: number } | null {
    const e = this.said(chatId, seq)
    if (!e || e.role !== 'user') return null
    return this.db
      .transaction(() => {
        const newer = this.log
          .prepare("SELECT 1 FROM chat_events WHERE chatId=? AND seq>=? AND kind='user' LIMIT 1")
          .get(chatId, to)
        if (newer) return null
        const rows = this.db
          .prepare(
            'SELECT position, data FROM transcript_items WHERE chatId=? ORDER BY position DESC'
          )
          .iterate(chatId) as IterableIterator<{ position: number; data: string }>
        let at = -1
        let id = ''
        for (const r of rows) {
          const { kind, msg } = JSON.parse(r.data) as { kind: string; msg: Msg }
          if (kind !== 'msg' || msg.role !== 'user' || msg.system || isSystemNotice(msg)) continue
          if (!msg.via && (msg.id === e.id || squash(msg.text) === squash(e.text))) {
            at = r.position
            id = msg.id
          }
          break
        }
        if (at < 0) return null
        const removed = this.db
          .prepare('DELETE FROM transcript_items WHERE chatId=? AND position>=?')
          .run(chatId, at).changes
        this.db.prepare('UPDATE transcripts SET length=? WHERE id=?').run(at, chatId)
        this.touch(chatId)
        return { id, removed }
        // Asked for at once: it waits for another program that holds the file, instead of failing half way.
      })
      .immediate()
  }

  /** A window that read the copy before this must read it again before it saves. */
  private touch(chatId: string): void {
    this.db
      .prepare('UPDATE transcripts SET revision=revision+1, operation=NULL, updatedAt=? WHERE id=?')
      .run(Date.now(), chatId)
  }
}
