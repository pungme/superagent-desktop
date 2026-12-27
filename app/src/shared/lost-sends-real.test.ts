import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { lostSends, putBack, type LogMark, type SentMessage } from './lost-sends'
import type { Keyed } from './transcript-merge'

/**
 * What the put-back would do to every conversation of a data_copy folder (COVE_PERF_DATA), with the
 * app's own rules. LOST_EXPECT=<n> is how many messages are known to be really lost there.
 */
const DATA = process.env.COVE_PERF_DATA

it.skipIf(!DATA)('puts back only what is really gone, in every conversation', () => {
  const cove = new DatabaseSync(join(DATA!, 'cove.db'), { readOnly: true })
  const saved = new DatabaseSync(join(DATA!, 'transcripts.sqlite'), { readOnly: true })
  const back: string[] = []
  let chats = 0
  for (const { id } of saved.prepare('SELECT id FROM transcripts').all() as { id: string }[]) {
    const sent = (
      cove
        .prepare("SELECT seq, ts, data FROM chat_events WHERE chatId=? AND kind='user' ORDER BY seq")
        .all(id) as { seq: number; ts: number; data: string }[]
    ).flatMap(({ seq, ts, data }): SentMessage[] => {
      const e = JSON.parse(data)
      if (e.from !== 'desktop' || e.source || e.via) return []
      return [{ seq, ts, id: e.id, text: e.text ?? '', imageCount: e.images?.length, replyTo: e.replyTo }]
    })
    if (!sent.length) continue
    chats++
    let items = (
      saved.prepare('SELECT data FROM transcript_items WHERE chatId=? ORDER BY position').all(id) as { data: string }[]
    ).map((r) => JSON.parse(r.data) as Keyed)
    const near = (seq: number, cmp: string, dir: string): LogMark[] =>
      (
        cove
          .prepare(
            `SELECT kind, data FROM chat_events WHERE chatId=? AND seq ${cmp} ? AND kind IN ('tool','assistant') ORDER BY seq ${dir} LIMIT 4`
          )
          .all(id, seq) as { kind: string; data: string }[]
      ).map(({ kind, data }) => {
        const e = JSON.parse(data)
        return kind === 'tool' ? { tool: e.id } : { said: e.text ?? '' }
      })
    for (const l of lostSends(items, sent)) {
      const out = putBack(items, l, near(l.seq, '<', 'DESC'), near(l.seq, '>', 'ASC'))
      if (!out) continue
      items = out
      back.push(`${id} ${new Date(l.ts).toISOString()} pictures=${l.imageCount ?? 0} reply=${!!l.replyTo} ${JSON.stringify(l.text.slice(0, 160))}`)
    }
  }
  writeFileSync(process.env.LOST_OUT ?? '/dev/stdout', `${chats} conversations, put back: ${back.length}\n${back.join('\n')}\n`)
  if (process.env.LOST_EXPECT) expect(back).toHaveLength(Number(process.env.LOST_EXPECT))
}, 120_000)
