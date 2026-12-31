import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConductorSession } from '../../../shared/conductor'
import { EMPTY_WALK, decisionFeed, show, sync, toDecision, type Decision, type DecisionFeed, type DecisionSource } from '../../../shared/decisions'

vi.mock('../state', () => ({ useStore: { getState: () => ({}) } }))
vi.mock('./open-conductor', () => ({ openConductor: async () => undefined }))
const { decide, useDecisionStore, watchDecisions } = await import('./decisions-store')
const { endedAsks } = await import('./ended-asks')

const ask = (chatId: string, requestId: string, at = 1): DecisionSource => ({
  chatId, title: chatId, ticket: null, updatedAt: at,
  approval: { requestId, preview: 'git push', toolName: 'Bash' }
})
const feed = (open: DecisionSource[]): DecisionFeed => ({ chatId: 'main', agents: ['A', 'B'], open })
/** The card of B is up, the way it was left. */
function up(open: DecisionSource[]): void {
  const w = show(sync(EMPTY_WALK, open.map(toDecision).filter((d): d is Decision => !!d), 1), 'a:b1')
  useDecisionStore.setState({ of: { w: { feed: feed(open), walk: w, flash: 3 } } })
}
const now = (): { cur: string | null; mode: string; flash: number } => {
  const { walk, flash } = useDecisionStore.getState().of.w
  return { cur: walk.cur, mode: walk.mode, flash }
}
beforeEach(() => endedAsks.clear())

describe('Decide on a request another card is up beside', () => {
  it('that still waits: exactly it, lit', () => {
    up([ask('A', 'a1', 1), ask('B', 'b1', 2), ask('A', 'a2', 3)])
    expect(decide('w', 'A', undefined, false, 'a2')).toBe(true)
    expect(now()).toEqual({ cur: 'a:a2', mode: 'card', flash: 4 })
  })
  // Answered elsewhere or run out: the window hears of both the same way, before the list is read again.
  it.each(['answered', 'expired'])('that was %s: the same chat’s next one, never the card that was up', () => {
    up([ask('A', 'a1', 1), ask('B', 'b1', 2), ask('A', 'a2', 3)])
    endedAsks.add('a2')
    expect(decide('w', 'A', undefined, false, 'a2')).toBe(true)
    expect(now()).toEqual({ cur: 'a:a1', mode: 'card', flash: 4 })
  })
  it('that is over, and nothing else of that chat waits: says so, and lights nothing', () => {
    up([ask('B', 'b1', 2), ask('A', 'a2', 3)])
    endedAsks.add('a2')
    expect(decide('w', 'A', undefined, false, 'a2')).toBe(false)
    expect(now()).toEqual({ cur: 'a:b1', mode: 'card', flash: 3 })
  })
  it('that the list does not have yet: the other card folds, unlit', () => {
    up([ask('B', 'b1', 2)])
    expect(decide('w', 'A', undefined, false, 'a9')).toBe(true)
    expect(now()).toEqual({ cur: null, mode: 'bar', flash: 3 })
    // The same without a name: a question answered meanwhile.
    up([ask('B', 'b1', 2)])
    decide('w', 'A')
    expect(now()).toEqual({ cur: null, mode: 'bar', flash: 3 })
  })
})

describe('Decide before the list came', () => {
  const load = async (open: DecisionSource[], before?: () => void): Promise<void> => {
    useDecisionStore.setState({ of: {} })
    const on = (): (() => void) => () => undefined
    vi.stubGlobal('window', {
      addEventListener: on,
      removeEventListener: on,
      cove: { conductorDecisions: async () => feed(open), onConductorChanged: on, onAsksChanged: on, onGuardrailResolved: on }
    })
    expect(decide('w', 'A', undefined, false, 'a2')).toBe(true)
    before?.()
    const stop = watchDecisions('w')
    await new Promise((r) => setTimeout(r, 20))
    stop()
    vi.unstubAllGlobals()
  }
  const open = [ask('A', 'a1', 1), ask('B', 'b1', 2), ask('A', 'a2', 3)]
  it('the named one as soon as it is here', async () => {
    await load(open)
    expect(now()).toMatchObject({ cur: 'a:a2', mode: 'card' })
  })
  it('not in the list, and one of another chat alone in it: that one does not open in its place', async () => {
    await load([ask('B', 'b1', 2)])
    expect(now()).toEqual({ cur: null, mode: 'bar', flash: 0 })
  })
  it('over by then: no card is put in front', async () => {
    await load(open, () => endedAsks.add('a2'))
    expect(now()).toEqual({ cur: null, mode: 'bar', flash: 0 })
  })
})

describe('Decide on an agent the person marked by hand', () => {
  it.each(['later', 'waiting', 'idle', 'done'] as const)('%s: its own question comes up', (state) => {
    const of = (id: string, over: Partial<ConductorSession>): ConductorSession =>
      ({ chatId: id, title: id, ticket: null, summary: '', status: 'needs-you', updatedAt: 1, ask: { question: `${id}?`, options: [{ label: 'Yes' }, { label: 'No' }] }, ...over }) as ConductorSession
    const f = decisionFeed('main', [of('B', {}), of('A', { status: 'idle', state })])
    const w = sync(EMPTY_WALK, f.open.map(toDecision).filter((d): d is Decision => !!d), 1)
    useDecisionStore.setState({ of: { w: { feed: f, walk: w, flash: 0 } } })
    expect(decide('w', 'A')).toBe(true)
    expect(now()).toMatchObject({ mode: 'card', flash: 1 })
    const { walk } = useDecisionStore.getState().of.w
    expect(walk.items[walk.cur!].chatId).toBe('A')
  })
})
