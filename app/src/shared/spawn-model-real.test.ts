/**
 * Opt-in replay on real agents (SPAWN_ROWS=<json> from a data_copy clone): which of last week's
 * Conductor agents the rule would start on Sonnet, what they cost, and whether any of them edited
 * or committed (it must be none, or close to none).
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, writeFileSync } from 'node:fs'
import { spawnModelFor } from './spawn-model'

const file = process.env.SPAWN_ROWS
describe.skipIf(!file)('spawn model on real agents', () => {
  it('classifies', () => {
    const rows = JSON.parse(readFileSync(file!, 'utf8')) as {
      title: string
      brief: string
      reviewer: boolean
      provider: string
      models: string[]
      cost: number
      wrote: boolean
      committed: boolean
    }[]
    const out = rows.map((r) => ({
      ...r,
      brief: r.brief.slice(0, 160),
      // The stored first message carries the role line Superagent put in front (withRole): read it back.
      sonnet:
        spawnModelFor({
          title: r.title,
          brief: r.brief.replace(/^ROLE: \w+[^\n]*\n*/, ''),
          role: /^ROLE: (\w+)/.exec(r.brief)?.[1] ?? null,
          reviewer: r.reviewer,
          provider: r.provider,
          appModel: ''
        }) != null
    }))
    if (process.env.SPAWN_OUT) writeFileSync(process.env.SPAWN_OUT, JSON.stringify(out, null, 1))
    const picked = out.filter((r) => r.sonnet)
    const opusCost = picked
      .filter((r) => r.models.some((m) => /opus|fable/.test(m)))
      .reduce((a, r) => a + r.cost, 0)
    console.log(
      `agents ${out.length}; to Sonnet ${picked.length} (reviewers ${picked.filter((r) => r.reviewer).length}); ` +
        `of those ran on Opus/Fable: ${picked.filter((r) => r.models.some((m) => /opus|fable/.test(m))).length} costing $${opusCost.toFixed(0)}; ` +
        `edited ${picked.filter((r) => r.wrote).length}, committed ${picked.filter((r) => r.committed).length}`
    )
    expect(out.length).toBeGreaterThan(0)
  })
})
