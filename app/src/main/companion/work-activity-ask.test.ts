import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * A question with a scope, a plain summary and pictures (shared/ask-plain.ts, shared/agent-images.ts) and the phone's
 * Live Activity: the card counts exactly what the decision card and the phone's list hold, and nothing of the summary
 * or the pictures is in the card, its push, its start or the alert.
 */
const h = vi.hoisted(() => ({ busy: [] as [string, string][] }))
vi.mock('electron', () => ({ powerMonitor: { on: () => undefined } }))
vi.mock('./battery', () => ({ latestBattery: () => undefined, freshBattery: async () => undefined }))
vi.mock('./cpu', () => ({ macCpu: { look: () => undefined, percent: () => undefined, fresh: async () => undefined } }))
vi.mock('../hooks', () => ({ hasPendingGate: () => false, hookBus: { on: () => undefined } }))
vi.mock('../conductor-store', () => ({ conductorOfWorker: () => 'w', conductorOfMain: () => null }))
vi.mock('../store', () => ({
  getDb: () => ({}),
  getChat: () => ({ title: 'T' }),
  isIncognitoChat: () => false,
  kvGet: () => undefined,
  kvSet: () => undefined,
  kvDel: () => undefined
}))
vi.mock('./log', () => ({ generatingChats: () => h.busy, logBus: { on: () => undefined } }))
vi.mock('./devices', () => ({ listDevices: () => [{ id: 'p1' }] }))
vi.mock('./identity', () => ({ protect: (b: Buffer) => b, unprotect: (b: Buffer) => b }))
vi.mock('../util', () => ({ conductorChangedStamp: () => 0 }))

import { pendingAsk } from '../../shared/ask-block'
import type { ConductorSession } from '../../shared/conductor'
import { decisionFeed, needsPerson, phoneFeed } from '../../shared/decisions'
import { digestPush, turnMoment } from '../../shared/push-digest'
import { openWork, startPush, WorkActivity, type WorkItem, type WorkNeed, type WorkPush } from './work-activity'
import { countWork } from './work-activity-live'

const T = 1_800_000_000_000
const key = Buffer.alloc(32, 7)
const PLAIN = 'Zebra words for somebody who reads no code.'
const PICTURE = '/Users/me/p/giraffe.png'
const SECRET = /zebra|giraffe/i
const reply = (scope: string, plain?: string): string =>
  `Ready.\n\n![The new page](${PICTURE})\n\n` +
  '```ask\n' +
  JSON.stringify({ question: 'Build this one?', scope, ...(plain ? { plain } : {}), options: [{ label: 'Yes' }, { label: 'No' }] }) +
  '\n```'
const agent = (n: number, state: string, plain?: string): ConductorSession =>
  ({
    chatId: `c${n}`,
    title: `Agent ${n}`,
    ticket: n,
    summary: '',
    state,
    status: 'waiting',
    updatedAt: T,
    ask: pendingAsk(reply(`commit ${n}`, plain)),
    askAt: T - n * 1000,
    askImages: [{ src: PICTURE, alt: 'giraffe', option: 0, w: 10, h: 10 }]
  }) as unknown as ConductorSession

/** What the Mac counts for these agents, and the list it counts from. */
function counted(all: ConductorSession[], items: WorkItem[] = [], needs: WorkNeed[] = []) {
  const feed = decisionFeed('main', all)
  const tools = {
    conductorOverview: () => [{ workspaceId: 'w', needsYou: 0, working: 1, ready: 0 }],
    agentsAtWork: () => [],
    needsThePerson: () => needsPerson(feed, all, () => false)
  } as never
  return { feed, count: countWork(tools, items, needs), items, needs }
}

describe('a question with a summary and pictures, and the card on the phone', () => {
  beforeEach(() => void (h.busy = []))

  it('counts what the decision card holds, under the names the phone’s list has', () => {
    const { feed, count, needs } = counted([agent(1, 'needs-you', PLAIN), agent(2, 'waiting', PLAIN), agent(3, 'needs-you')])
    expect(feed.open).toHaveLength(3)
    expect(count.needsYou).toBe(3)
    expect(needs.map((n) => n.id)).toEqual(phoneFeed(feed).open.map((d) => d.id))
  })

  it('a summary changes no number, no order and no name', () => {
    const of = (plain?: string) => counted([agent(1, 'needs-you', plain), agent(2, 'needs-you', plain)])
    const [a, b] = [of(PLAIN), of()]
    expect(a.count).toEqual(b.count)
    expect(a.needs).toEqual(b.needs)
  })

  it('nothing of either is in what is counted, in the sealed card, in its start or in what a tap asks for', () => {
    const { count, items, needs } = counted([agent(1, 'needs-you', PLAIN)])
    expect(JSON.stringify([count, items, needs])).not.toMatch(SECRET)
    const sent: WorkPush[] = []
    const w = new WorkActivity({
      count: () => count,
      items: () => items,
      needs: () => needs,
      push: (p) => !!sent.push(p),
      paired: () => true,
      save: () => undefined,
      now: () => T
    })
    w.register({ device: 'p1', token: 'ab'.repeat(32), env: 'production', key: key.toString('base64'), titles: true })
    const start = startPush({ device: 'p1', token: 'cd'.repeat(32), env: 'production', id: 'k', key: key.toString('base64') }, w.facts())
    expect(sent).toHaveLength(1)
    for (const p of [sent[0], start]) {
      const open = openWork(key, (p.payload.aps as { 'content-state': { sealed: string } })['content-state'].sealed)
      expect(open).toMatchObject({ needsYou: 1, more: { questions: 1 } })
      expect(JSON.stringify([p, open])).not.toMatch(SECRET)
    }
  })

  it.each(['worker', 'conductor', 'solo'] as const)('the alert of a %s asks the question itself', (role) => {
    const m = turnMoment({ role, reply: reply('commit 1', PLAIN) + '\n\nNEEDS YOU: Build it?' })
    expect(m).toMatchObject({ kind: 'ask', line: 'Build this one?', ask: { question: 'Build this one?', options: ['Yes', 'No'] } })
    const push = digestPush([{ ...m!, chatId: 'c1', at: T }])
    expect(push!.body).toContain('Build this one?')
    expect(JSON.stringify([m, push])).not.toMatch(SECRET)
  })
})
