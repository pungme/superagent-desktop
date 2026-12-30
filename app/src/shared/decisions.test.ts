import { describe, expect, it } from 'vitest'
import type { ConductorSession } from './conductor'
import {
  EMPTY_WALK,
  answerLine,
  answerWords,
  decisionFeed,
  fold,
  goOn,
  goWord,
  kindsLine,
  later,
  nextOf,
  previous,
  reopen,
  settle,
  show,
  sync,
  toDecision,
  waitingIds,
  type Decision,
  type DecisionSource,
  type Walk
} from './decisions'

const ask = (question: string, ...labels: string[]): NonNullable<DecisionSource['ask']> => ({
  question,
  options: (labels.length ? labels : ['Yes', 'No']).map((label) => ({ label }))
})
const src = (n: number, over: Partial<DecisionSource> = {}): DecisionSource => ({
  chatId: `c${n}`,
  title: `Agent ${n}`,
  ticket: n,
  updatedAt: n,
  ...over
})
const D = (n: number, over: Partial<DecisionSource> = {}): Decision => toDecision(src(n, over))!
const q = (n: number, at = n): Decision => D(n, { ask: ask(`Which colour for ${n}?`), askAt: at })
const go = (n: number): Decision => D(n, { ask: ask(`Release ${n}?`, 'Release it now', 'Not yet'), askAt: n })
const key = (n: number, id = `gate-${n}`): Decision =>
  D(n, { approval: { requestId: id, toolName: 'mcp__cove-browser__run_with_key', preview: 'Use the key “k” in:', openOnly: true } })
const perm = (n: number): Decision => D(n, { approval: { requestId: `gate-${n}`, toolName: 'Bash', preview: 'git push' } })
const HERE = { text: 'Yes', by: 'here' as const, at: 1 }
const nums = (w: Walk): number[] => w.round.map((id) => w.items[id].ticket!)
const cur = (w: Walk): number | undefined => (w.cur ? w.items[w.cur].ticket! : undefined)

describe('the order and the bar', () => {
  it('agents that stand still first, then questions oldest first, then what lets something out', () => {
    const w = sync(EMPTY_WALK, [go(1), q(2, 20), q(3, 10), key(4), perm(5)], 0)
    expect(nums(w)).toEqual([4, 5, 3, 2, 1])
    expect(w.mode).toBe('bar')
    expect(kindsLine(w.round.map((id) => w.items[id]))).toBe('a key, a permission, 2 questions and a release')
  })
  it('one alone is on screen at once; folded, it stays folded', () => {
    const w = sync(EMPTY_WALK, [q(1)], 0)
    expect([w.mode, cur(w)]).toEqual(['card', 1])
    const f = fold(w)
    expect(f.mode).toBe('bar')
    expect(sync(f, [q(1)], 1).mode).toBe('bar')
  })
  it('names what lets something out by its words', () => {
    expect(goWord(ask('Merge the search?', 'Merge it'))).toBe('merge')
    expect(goWord(ask('Delete the 14 test orders?', 'Delete them'))).toBe('delete')
    expect(goWord(ask('Which blue?', 'Lighter'))).toBeNull()
    expect(goWord(ask('Push it live?', 'Yes'))).toBe('release')
    expect(goWord(ask('Force-push over main?', 'Yes'))).toBe('delete')
    expect(goWord(ask('Roll back production?', 'Yes'))).toBe('release')
    expect(goWord(ask('Drop the orders table?', 'Yes'))).toBe('delete')
    expect(goWord(ask('Drop the shadow?', 'Yes'))).toBeNull()
  })
})

describe('one after another', () => {
  const start = (): Walk => {
    const w = sync(EMPTY_WALK, [key(1), q(2), go(3)], 0)
    return show(w, w.round[0])
  }
  it('answer, answer, answer, That’s all', () => {
    let w = start()
    for (const n of [1, 2, 3]) {
      expect(cur(w)).toBe(n)
      w = goOn(settle(w, w.cur!, HERE))
    }
    expect(w.mode).toBe('end')
    expect(fold(w)).toEqual(EMPTY_WALK)
  })
  it('Later answers nothing, goes on and is kept to the end', () => {
    let w = start()
    const first = w.cur!
    w = later(w, first)
    expect(w.done).toEqual({})
    expect(cur(w)).toBe(2)
    w = goOn(settle(w, w.cur!, HERE))
    w = goOn(settle(w, w.cur!, HERE))
    expect(w.mode).toBe('end')
    expect(w.later).toEqual([first])
    // "Decide now" takes it up again.
    expect(show(w, first).later).toEqual([])
    // Closed, it still stands on one line.
    expect([fold(w).mode, nums(fold(w))]).toEqual(['bar', [1]])
  })
  it('back, and on again past the answered one', () => {
    let w = start()
    w = goOn(settle(w, w.cur!, HERE))
    w = previous(w)
    expect(cur(w)).toBe(1)
    expect(w.items[nextOf(w)!].ticket).toBe(2)
  })
  it('stepping, folding and Later never settle anything', () => {
    let w = start()
    for (const f of [fold, (x: Walk): Walk => show(x, x.round[0]), previous, (x: Walk): Walk => later(x, x.cur!), goOn])
      w = f(w)
    expect(w.done).toEqual({})
    expect(w.round).toHaveLength(3)
  })
})

describe('while the card is up', () => {
  const up = (): Walk => {
    const w = sync(EMPTY_WALK, [q(2), go(3)], 0)
    return show(w, w.round[0])
  }
  it('a new one never takes the place of the one on screen: a key goes next, a question last', () => {
    const w = sync(up(), [q(2), go(3), key(4), q(5)], 1)
    expect(cur(w)).toBe(2)
    expect(nums(w)).toEqual([2, 4, 3, 5])
    expect(w.fresh).toBe(2)
  })
  it('of two keys that came later the one that waits longer is first, folded or not', () => {
    const w = sync(sync(up(), [q(2), go(3), key(4)], 1), [q(2), go(3), key(4), key(5)], 2)
    expect(nums(w)).toEqual([2, 4, 5, 3])
    expect(nums(fold(w))).toEqual([4, 5, 2, 3])
  })
  it('a second prompt of the same agent does not either', () => {
    const w0 = sync(EMPTY_WALK, [key(1, 'gate-a')], 0)
    const w = sync(w0, [key(1, 'gate-b'), key(1, 'gate-a')], 1)
    expect(w.cur).toBe('a:gate-a')
    expect(w.round).toEqual(['a:gate-a', 'a:gate-b'])
  })
  it('one answered on the phone stays there, settled, and does not jump', () => {
    const w0 = up()
    const w = sync(settle(w0, w0.cur!, { ...HERE, by: 'phone' }), [go(3)], 1)
    expect([w.mode, cur(w), w.done[w.cur!].by]).toEqual(['card', 2, 'phone'])
  })
  it('one that went away stays too; one that was never looked at just leaves', () => {
    const w0 = up()
    const gone = sync(w0, [go(3)], 1)
    expect([cur(gone), gone.done[gone.cur!].by]).toEqual([2, 'gone'])
    // It turns out to have been answered: that is what stands there.
    expect(settle(gone, gone.cur!, { ...HERE, by: 'phone' }).done[gone.cur!].text).toBe('Yes')
    expect(nums(sync(w0, [q(2)], 1))).toEqual([2])
  })
  it('an answer that did not go through waits again; a second answer changes nothing', () => {
    const w0 = up()
    const id = w0.cur!
    const w = settle(w0, id, HERE)
    expect(settle(w, id, { text: 'No', by: 'here', at: 2 })).toBe(w)
    // Main still lists it for a moment: it stays answered.
    expect(sync(w, [q(2), go(3)], 1).done[id]).toEqual(HERE)
    expect(waitingIds(reopen(w, id))).toContain(id)
  })
  it('something new ends "That’s all"', () => {
    let w = up()
    w = goOn(settle(w, w.cur!, HERE))
    w = goOn(settle(w, w.cur!, HERE))
    w = sync(w, [], 1)
    expect(w.mode).toBe('end')
    w = sync(w, [q(9)], 2)
    expect([w.mode, cur(w)]).toEqual(['card', 9])
  })
  it('nothing changed is the very same walk', () => {
    const w = up()
    expect(sync(w, [q(2), go(3)], 5)).toBe(w)
  })
})

describe('the feed', () => {
  const s = (n: number, over: Partial<ConductorSession>): ConductorSession =>
    ({ chatId: `c${n}`, title: `Agent ${n}`, ticket: n, summary: '', status: 'needs-you', updatedAt: n, ...over }) as ConductorSession
  it('has what waits: not a closed or working agent, not an expired sign-in', () => {
    const f = decisionFeed('main', [
      s(1, { ask: ask('A?') }),
      s(2, { ask: ask('B?'), status: 'working' }),
      s(3, { ask: ask('C?'), status: 'closed' }),
      s(4, { ask: ask('Sign in'), signIn: { accountId: 'a', provider: 'claude', who: 'x', since: 1, chatId: 'c4' } }),
      s(5, {})
    ])
    expect(f.open.map((x) => x.ticket)).toEqual([1])
    expect(f.agents).toEqual(['c1', 'c2', 'c4', 'c5'])
  })
  it('the Conductor’s own question is in it; its copy of an agent’s question is not', () => {
    const agents = [s(1, { ask: ask('Which blue?', 'Lighter', 'Same') })]
    const own = decisionFeed('main', agents, { ask: ask('Start the next one?'), at: 5 })
    expect(own.open.map((x) => !!x.main)).toEqual([false, true])
    expect(decisionFeed('main', agents, { ask: ask('#1 Agent 1: which of the two blues?', 'A', 'B') }).open).toHaveLength(1)
  })
})

it('the line an answer leaves', () => {
  expect(answerLine({ text: answerWords(true, 'mcp__cove-browser__run_with_key'), ticket: 214, title: 'Test the replies' })).toBe(
    '✓ You: Allowed once · #214 Test the replies'
  )
  expect(answerLine({ text: answerWords(false, 'Bash'), phone: true })).toBe('✓ You, on your phone: Not allowed')
  expect(answerWords(true, 'Bash', 'turn')).toBe('Allowed for this turn')
})
