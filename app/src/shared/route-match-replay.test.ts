/**
 * The real cases (fixtures/route-misroutes-2026-12-07.json, scrubbed, from a data_copy of five
 * Conductors): spawns that started a new agent for work an agent already had, and new topics that
 * must stay new. Each is replayed against the agents as they stood at that moment.
 */
import { describe, expect, it } from 'vitest'
import fixture from './fixtures/route-misroutes-2026-12-07.json'
import { matchRoute, servedMessage, type PersonMessage, type RouteAgent } from './route-match'

interface Case {
  project: string
  label: string
  expect: 'strong' | 'weak' | 'none'
  owner: number | null
  title: string
  task: string
  now: number
  pending: {
    text: string
    replyTo: string | null
    at?: number
    prevMain: { text: string; at?: number } | null
  }[]
  screenText: string[]
  /** The agent this spawn made (left out of its own snapshot). */
  spawned: string
}
interface Row {
  chatId: string
  ticket: number | null
  title: string
  key: string | null
  closedAt: number | null
  created: number
}

const { cases, projects } = fixture as unknown as { cases: Case[]; projects: Record<string, Row[]> }

/** The project's agents as they stood when the spawn was made (as conductor-tools' routeFirst reads them). */
function agentsAt(c: Case): RouteAgent[] {
  return projects[c.project]
    .filter((a) => a.created < c.now && a.chatId !== c.spawned)
    .map((a) => ({
      chatId: a.chatId,
      ticket: a.ticket,
      title: a.title,
      key: a.key,
      closedAt: a.closedAt != null && a.closedAt <= c.now ? a.closedAt : null,
      lastActive: a.created
    }))
}

function verdict(c: Case, extra: { refusedFor?: string[] } = {}): ReturnType<typeof matchRoute> {
  const pending: PersonMessage[] = c.pending.map((m) => ({ ...m, replyTo: m.replyTo ?? undefined }))
  const served = servedMessage(pending, { title: c.title, task: c.task })
  return matchRoute(
    {
      title: c.title,
      task: c.task,
      person: served,
      prevMain: served?.prevMain ?? null,
      screenText: c.screenText,
      now: c.now,
      ...extra
    },
    agentsAt(c)
  )
}

const owners = (v: ReturnType<typeof matchRoute>): (number | null)[] =>
  v.kind === 'strong' || v.kind === 'piled'
    ? [v.agent.ticket]
    : v.kind === 'weak'
      ? v.candidates.map((x) => x.agent.ticket)
      : []

describe('real misroutes now reach their owner', () => {
  const follow = cases.filter((c) => c.label === 'follow-up')
  it('has the cases', () => expect(follow.length).toBeGreaterThanOrEqual(15))
  for (const c of follow)
    it(`${c.project}: "${c.title}" → #${c.owner} (${c.expect})`, () => {
      const v = verdict(c)
      expect(v.kind).toBe(c.expect)
      expect(owners(v)).toContain(c.owner)
    })

  it('wepush: the WD-79 reviewer spawned again without its key is still turned away', () => {
    const c = cases.find((x) => x.title === 'WD-79 independent re-review')!
    const first = verdict(c)
    if (first.kind !== 'weak') throw new Error('expected weak')
    const again = verdict(
      { ...c, title: 'Discovery independent re-review' },
      { refusedFor: first.candidates.map((x) => x.agent.chatId) }
    )
    expect(again.kind).toBe('weak')
    expect(owners(again)).toContain(109)
  })
})

describe('real new topics stay new', () => {
  for (const c of cases.filter((x) => x.label === 'new topic'))
    it(`${c.project}: "${c.title}"`, () => expect(verdict(c).kind).toBe('none'))
})
