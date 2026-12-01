import { describe, expect, it } from 'vitest'
import {
  agentStatus,
  isStoppedWhy,
  judgeReply,
  judgeReviewer,
  type ReplyState,
  type StateInput
} from './conductor-state'
import { filterCounts, groupOf, orderAgents, stateLabel, type ConductorSession } from './conductor'

/**
 * 2026-12-01, the mff-landingpage Conductor: "WAITING 17", and nearly none of them waited on anything
 * ("why so many in waiting man?"). Eleven finished reviewers, two old agents and three real waits,
 * replayed as the app judges them: only the real waits stay in Waiting (rules v10).
 */
const base: StateInput = {
  closed: false,
  approval: false,
  ask: false,
  generating: false,
  background: 0
}

const VERDICT = 'Typecheck and tests pass.\n\nVERDICT: pass with notes\nSUMMARY: fine\nFINDINGS: none'
const NO_VERDICT = 'I read the diff. Still checking the dark screens.'

interface Row {
  n: number
  title: string
  reviewer: boolean
  reply: string
  /** A saved state from an older build (rules v8/v9), as in the stores. */
  saved: { state: ReplyState; why: string }
}

const rows: Row[] = [
  // Finished reviewers: their job is the verdict.
  ...[112, 114, 115, 130, 134, 136, 140].map<Row>((n) => ({
    n,
    title: `Review: change ${n}`,
    reviewer: true,
    reply: VERDICT,
    saved: { state: 'idle', why: 'not finished' }
  })),
  // Reviewers that never reached a verdict: stopped, not waiting.
  { n: 141, title: 'Review: combined result on main', reviewer: true, reply: NO_VERDICT, saved: { state: 'waiting', why: 'access' } },
  { n: 143, title: 'Review: Mark ticket', reviewer: true, reply: VERDICT, saved: { state: 'idle', why: 'not finished' } },
  { n: 144, title: 'Review: Reminder emails', reviewer: true, reply: VERDICT, saved: { state: 'idle', why: 'not finished' } },
  { n: 145, title: 'Review: Run-of-show', reviewer: true, reply: NO_VERDICT, saved: { state: 'idle', why: 'no DONE line' } },
  { n: 146, title: 'Review: Reminder emails', reviewer: true, reply: VERDICT, saved: { state: 'idle', why: 'not finished' } },
  { n: 147, title: 'Review: Mark ticket', reviewer: true, reply: VERDICT, saved: { state: 'idle', why: 'not finished' } },
  // Old agents.
  { n: 103, title: 'MOFF admin', reviewer: false, reply: 'Done with the pages.', saved: { state: 'idle', why: 'not finished' } },
  { n: 104, title: 'Marketing', reviewer: false, reply: 'Pushed to main.', saved: { state: 'idle', why: 'no DONE line' } },
  // The three real waits.
  { n: 128, title: 'Reminder emails', reviewer: false, reply: 'x', saved: { state: 'waiting', why: "Pung's go for the deploy and his \"send it\"" } },
  { n: 142, title: 'Mark ticket "won\'t come"', reviewer: false, reply: 'x', saved: { state: 'waiting', why: '128 to land on main (then I rebase)' } },
  { n: 135, title: 'Run-of-show timetable', reviewer: false, reply: 'x', saved: { state: 'needs-you', why: 'your go to deploy the mail function and the timetable' } }
]

/** What the migration does on first launch (`judgeLatest`): reviewers by their verdict, others as before. */
function migrated(r: Row): { state: ReplyState; why: string } {
  if (!r.reviewer) return r.saved
  const j = judgeReviewer(r.reply) ?? judgeReply(r.reply)
  return { state: j.state, why: j.why }
}

function session(r: Row): ConductorSession {
  const saved = migrated(r)
  const st = agentStatus({ ...base, reviewer: r.reviewer, saved: { ...saved, by: 'agent' } })
  return {
    chatId: `c${r.n}`,
    title: r.title,
    ticket: r.n,
    summary: '',
    status: st.state === 'working' ? 'working' : 'idle',
    state: st.state,
    stateWhy: st.why,
    updatedAt: r.n
  } as ConductorSession
}

describe('the mff-landingpage Waiting 17, replayed', () => {
  const list = rows.map(session)
  const inGroup = (g: string): number[] => list.filter((s) => groupOf(s) === g).map((s) => s.ticket!).sort()

  it('only the three real waits stay in Waiting', () => {
    expect(inGroup('waiting')).toEqual([128, 135, 142])
    expect(filterCounts(list).waiting).toBe(3)
  })

  it('reviewers that delivered a verdict are Done', () => {
    expect(inGroup('done')).toEqual([112, 114, 115, 130, 134, 136, 140, 143, 144, 146, 147])
  })

  it('stopped agents with no report are Stopped, with the reason shown, never Waiting', () => {
    expect(inGroup('idle')).toEqual([103, 104, 141, 145])
    const word = (n: number): string => stateLabel(list.find((s) => s.ticket === n)!)
    expect(word(103)).toBe('Stopped · no report')
    expect(word(104)).toBe('Stopped · no DONE line')
    expect(word(141)).toBe('Stopped · no report')
    expect(filterCounts(list).stopped).toBe(4)
  })

  it('the list puts Stopped below Done, and the segment shows only them', () => {
    const order = orderAgents(list, 'active').map((s) => groupOf(s))
    expect(order.lastIndexOf('done')).toBeLessThan(order.indexOf('idle'))
    expect(orderAgents(list, 'stopped').map((s) => s.ticket).sort()).toEqual([103, 104, 141, 145])
  })

  it('a reviewer is Done on its verdict whatever its branch holds, but a verdictless one is not', () => {
    const done = agentStatus({ ...base, reviewer: true, saved: { state: 'done', why: 'verdict: pass', by: 'agent' }, unmerged: 4 })
    expect(done.state).toBe('done')
    const plain = agentStatus({ ...base, saved: { state: 'done', why: 'x', by: 'agent' }, unmerged: 4 })
    expect(plain).toMatchObject({ state: 'waiting', why: 'not on main yet' })
    expect(judgeReviewer(NO_VERDICT)).toBeNull()
  })

  it('"Access" with no ask block and no permission is Stopped; an open ask or permission still needs you', () => {
    expect(agentStatus({ ...base, saved: { state: 'waiting', why: 'access', by: 'agent' } })).toMatchObject({ state: 'idle', why: 'access' })
    expect(agentStatus({ ...base, ask: true, saved: { state: 'waiting', why: 'access', by: 'agent' } }).state).toBe('needs-you')
    expect(agentStatus({ ...base, approval: true, saved: { state: 'waiting', why: 'access', by: 'agent' } }).state).toBe('needs-you')
  })

  it('real waits are not Stopped', () => {
    for (const why of ['build slot', 'CI', 'e2e run', 'a reply', 'review', "Pung's go for the deploy", 'your answer', 'asks you: Which one?'])
      expect(isStoppedWhy(why)).toBe(false)
    for (const why of ['not finished', 'no DONE line', 'access', 'stopped', 'no report', 'stopped on an error', ''])
      expect(isStoppedWhy(why)).toBe(true)
  })
})
