import { it } from 'vitest'
import { readFileSync, writeFileSync } from 'node:fs'
import { handoffsIn } from './do-it-yourself'
const f = process.env.DYI_TURNS
it.skipIf(!f)('replays real turns (DYI_TURNS, DYI_OUT)', () => {
  const turns = JSON.parse(readFileSync(f!, 'utf8')) as { chat: string; reply: string; tools: string[] }[]
  const hits = turns.map((t) => ({ chat: t.chat.slice(0, 8), n: t.tools.length, h: handoffsIn(t.reply, t.tools) })).filter((x) => x.h.length)
  writeFileSync(process.env.DYI_OUT ?? '/dev/null', JSON.stringify({ turns: turns.length, flagged: hits.length, hits }, null, 1))
  console.log(turns.length, 'turns,', hits.length, 'flagged')
})
