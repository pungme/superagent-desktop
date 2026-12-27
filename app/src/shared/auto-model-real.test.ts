/**
 * Opt-in replay on real Conductor agents (AUTO_ROWS=<rows.json> from a data_copy clone, AUTO_OUT):
 * what Auto would have given each.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, writeFileSync } from 'node:fs'
import { autoPick } from './auto-model'

const file = process.env.AUTO_ROWS
const MODELS = [
  { id: 'opus', label: 'Opus 5.6' },
  { id: 'fable', label: 'Fable 5.2' },
  { id: 'sonnet', label: 'Sonnet 5.6' },
  { id: 'haiku', label: 'Haiku 5.5' }
]
describe.skipIf(!file)('Auto on real agents', () => {
  it('picks', () => {
    const rows = JSON.parse(readFileSync(file!, 'utf8')) as { id: string; title: string; brief: string; reviewer: boolean }[]
    const out = rows.map((r) => ({
      chat: r.id,
      ...autoPick(
        { title: r.title, text: r.brief, reviewer: r.reviewer, role: /ROLE: (\w+)/.exec(r.brief)?.[1] ?? null },
        MODELS
      )
    }))
    if (process.env.AUTO_OUT) writeFileSync(process.env.AUTO_OUT, JSON.stringify(out))
    expect(out.length).toBeGreaterThan(0)
  })
})
