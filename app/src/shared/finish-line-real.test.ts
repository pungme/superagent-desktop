// Opt-in: FINISH_ROWS=<json of the guard-marked agents from a data_copy clone>. Prints the label before/after.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { agentStatus } from './conductor-state'
import { stateLabel, type ConductorSession } from './conductor'

const f = process.env.FINISH_ROWS
describe.skipIf(!f)('real guard-marked agents', () => {
  it('none reads Waiting · stopped before finishing', () => {
    const rows = JSON.parse(readFileSync(f!, 'utf8')) as {
      t: number
      title: string
      state: string
      why: string
      by: string
      note: string
      reviewer: boolean
    }[]
    const out = rows.map((r) => {
      const s = agentStatus({
        closed: false,
        generating: false,
        background: 0,
        reviewer: r.reviewer,
        saved: { state: r.state as never, why: r.why, by: r.by as never, note: r.note }
      } as never)
      const c = {
        chatId: 'x',
        title: r.title,
        ticket: r.t,
        summary: '',
        status: 'idle',
        state: s.state,
        ...(s.why ? { stateWhy: s.why } : {}),
        updatedAt: 1
      } as ConductorSession
      return `#${r.t} ${r.title.slice(0, 30)} -> ${stateLabel(c)}`
    })
    console.log(out.join('\n'))
    expect(out.some((l) => /stopped before finishing/.test(l))).toBe(false)
  })
})
