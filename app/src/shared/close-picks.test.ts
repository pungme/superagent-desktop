import { describe, it, expect } from 'vitest'
import { askedToClose, closedBy, closeTaps, wordsLeaveOut, type CloseAskRecord, type CloseFactsOf, type CloseRow } from './close-picks'
import { closeSeveralQuestion } from './close-guard'

const NOW = 1_800_000_000_000
type Opt = string | { label: string; hint?: string }
const ask = (question: string, options: Opt[], ago: number, multiple = false): CloseRow => ({
  from: 'main',
  at: NOW - ago,
  text: `Hm.\n\n\`\`\`ask\n${JSON.stringify({ question, multiple, options: options.map((o) => (typeof o === 'string' ? { label: o } : o)) })}\n\`\`\``
})
const me = (text: string, ago: number, replyTo?: string): CloseRow => ({ from: 'person', text, at: NOW - ago, replyTo })
const got = (rows: CloseRow[], facts?: CloseFactsOf): number[][] =>
  closeTaps(rows, NOW, facts).picks.map((p) => [...p.agents].sort((a, b) => a - b))
const L = ['Keep them open', 'Close anyway']
const one = (q: string, pick: string, others: Opt[] = ['Keep']): number[] =>
  got([ask(q, [...others, pick], 9000), me(pick, 8000)]).flat()

describe('a worded question (no record)', () => {
  it('reads a plain close: a list, a range, a key', () => {
    expect(askedToClose('Close #1?')).toEqual([1])
    expect(askedToClose('Close #1, #2 and #3 anyway?')).toEqual([1, 2, 3])
    expect(askedToClose('Close all ten old reviews (#262, #263, #265)? Their folders stay for now.')).toEqual([262, 263, 265])
    expect(askedToClose('Close WD-299 (#142)? It has unmerged work.')).toEqual([142])
    expect(askedToClose('Close #278 to #280?')).toEqual([278, 279, 280])
  })
  it('only the close itself counts, not who is mentioned beside it', () => {
    expect(askedToClose('#5 is still working on the fixes. Close its old review #4?')).toEqual([4])
    expect(askedToClose('Close #4 anyway? #5 still has unsaved work.')).toEqual([4])
    expect(askedToClose("#250's work is merged. Close the review #262?")).toEqual([262])
    expect(askedToClose('#278 is still being edited. Close the old review #281?')).toEqual([281])
  })
  it.each([
    'Close these old reviews?',
    'Close the review of #265?',
    'Close #1 and keep #2?',
    'Close #1, #2 and #3, except #2?',
    'Close #1 now that #2 is merged?',
    'Close #1 once #2 is done?',
    'Close #1? Close #2 too?',
    'Close #1 and #2? #2 stays if it still runs.',
    'Close #1 and #2? The last one stays open.',
    'Should #1 stay, or close #2?',
    'Close #1 and #2 after merging?',
    'Close #1 and #2 and leave the folders?',
    'I will close #1.',
    'Do not close #1?'
  ])('unclear is nothing: %s', (q) => expect(askedToClose(q)).toEqual([]))
})

describe('the words on the button', () => {
  it.each(['Close anyway', 'Close them', 'Close them all', 'Close both', 'Close 2', 'Close all two', 'Yes, close them', 'Close the two old reviews'])(
    'yes: %s',
    (l) => expect(closedBy({ label: l }, [1, 2])).toEqual([1, 2])
  )
  it.each([
    'Close nothing',
    'Close later',
    'Close them later',
    'Close after merging',
    'Close when released',
    'Close the passed ones',
    'Close the others, keep #2',
    'Close the finished ones',
    'Close all 12',
    'Close it',
    'Close one',
    'Close #1 later',
    'Close #1, keep #2',
    'Close and discard',
    'Merge and close',
    'Do not close',
    'Keep both open'
  ])('no go: %s', (l) => {
    expect(closedBy({ label: l }, [1, 2])).toEqual([])
    expect(one('Close #1 and #2?', l)).toEqual([])
  })
  it('a button that names agents closes those; a hint that makes an exception closes none', () => {
    expect(one('Close #1 and #2?', 'Close #1 only')).toEqual([1])
    expect(closedBy({ label: 'Close anyway', hint: '#2 stays' }, [1])).toEqual([])
    expect(closedBy({ label: 'Close anyway', hint: 'All except the last' }, [1, 2])).toEqual([])
  })
})

describe('a question the tool built', () => {
  const q = closeSeveralQuestion([
    { name: '#1', kinds: ['unsaved'] },
    { name: 'WD-9 (#2)', kinds: ['unmerged'] }
  ])
  const records = [{ question: q.question, yes: q.options[1].label, agents: [1, 2], at: NOW - 10_000 }]
  it('closes the agents written down, whatever the words say', () => {
    const odd = { question: 'Close #1? #9 is not on main.', yes: 'Close anyway', agents: [1], at: NOW - 10_000 }
    expect(got([ask(q.question, L, 9000), me('Close anyway', 8000)], { records })).toEqual([[1, 2]])
    expect(got([ask(odd.question, L, 9000), me('Close anyway', 8000)], { records: [odd] })).toEqual([[1]])
  })
  it('only on its own yes', () => {
    for (const l of ['Close nothing', 'Close later', 'Close #9', 'Keep them open'])
      expect(got([ask(q.question, [l, 'Close anyway'], 9000), me(l, 8000)], { records })).toEqual([])
  })
})

describe('what the person was told', () => {
  const rec = (at: number, kinds: string[]): CloseAskRecord => {
    const q = closeSeveralQuestion([{ name: '#1', kinds: ['unmerged'] }])
    return { question: q.question, core: q.core, yes: 'Close anyway', agents: [1], told: { 1: kinds }, at }
  }
  const told = (question: string, records: CloseAskRecord[]): unknown =>
    closeTaps([ask(question, L, 9000), me('Close anyway', 8000)], NOW, { records }).picks.map((p) => p.told.get(1)?.kinds)
  it('comes from the record only, never from words the Conductor chose', () => {
    expect(told('Close #1?', [rec(NOW - 10_000, ['unmerged'])])).toEqual([undefined])
    expect(told(rec(0, []).question, [rec(NOW - 10_000, ['unmerged'])])).toEqual([['unmerged']])
  })
  it('holds when Main shortens or joins the question but keeps who and what', () => {
    expect(told('Close #1 (unmerged work)? Its folder stays.', [rec(NOW - 10_000, ['unmerged'])])).toEqual([['unmerged']])
    const two: CloseAskRecord = { question: 'x', core: 'Close #2 (unsaved work)?', yes: 'Close anyway', agents: [2], told: { 2: ['unsaved'] }, at: NOW - 10_000 }
    expect(got([ask('Close #1 (unmerged work)? Close #2 (unsaved work)?', L, 9000), me('Close anyway', 8000)], { records: [rec(NOW - 10_000, ['unmerged']), two] })).toEqual([[1, 2]])
  })
  it('a look made after the question was posted is not what it said', () => {
    expect(told(rec(0, []).question, [rec(NOW - 10_000, ['unmerged']), rec(NOW - 1000, ['unsaved'])])).toEqual([['unmerged']])
  })
})

describe('closeTaps', () => {
  const REAL =
    "Close the 12 reviews (#262, #263, #265, #267, #269, #271, #272, #278 to #282), and release what's now on main?"
  const hint = { label: 'Close anyway', hint: 'Closes all 12; branches and folders stay for now, and the clean-up deletes the folders later' }
  const all = [262, 263, 265, 267, 269, 271, 272, 278, 279, 280, 281, 282]
  it('the real question of 2026-12-25, alone and with a second button', () => {
    const q = ask(REAL, [hint, 'Release to TestFlight', 'Keep the reviews open'], 9000, true)
    expect(got([q, me('Close anyway', 8000)])).toEqual([all])
    expect(got([q, me('Close anyway, Release to TestFlight', 8000)])).toEqual([all])
    expect(got([q, me('Release to TestFlight', 8000)])).toEqual([])
    expect(got([q, me('Close anyway, Keep the reviews open', 8000)])).toEqual([])
  })
  it('a second button that is no other job, or names one of them, takes it out', () => {
    const pick = (b: string): number[] => got([ask('Close #1 and #2?', ['Close anyway', b], 9000, true), me(`Close anyway, ${b}`, 8000)]).flat()
    expect(pick('Merge #2')).toEqual([1])
    for (const b of ['Ask me later', 'Merge them first', 'Close later', 'Fix the problems']) expect(pick(b)).toEqual([])
  })
  it('two questions with the same button: the quoted one, else the one whose click was kept', () => {
    const rows = [ask('Close #1?', L, 9000), ask('Close #2?', L, 8000)]
    expect(got([...rows, me('Close anyway', 7000)])).toEqual([[2]])
    expect(got([...rows, me('Close anyway', 7000, 'Close #1?')])).toEqual([[1]])
    expect(got([...rows, me('Close anyway', 7000, 'something else entirely')])).toEqual([])
    // Answered on the card list or the phone: no quote, but the click was kept for its question.
    const clicked: CloseFactsOf['clicked'] = (s) =>
      s.question === 'Close #1?' ? { at: NOW - 7100, choice: ['Close anyway'], via: 'phone' } : undefined
    expect(got([...rows, me('Close anyway', 7000)], { clicked })).toEqual([[1]])
    // The Conductor's own answer is never the person's.
    expect(got([...rows, me('Close anyway', 7000)], { clicked: () => ({ at: NOW - 7100, choice: ['Close anyway'], via: 'auto' }) })).toEqual([])
  })
  it('is no go without a question, or half an hour old', () => {
    expect(got([me('Close anyway', 8000)])).toEqual([])
    expect(got([ask('Close #1?', L, 9e6), me('Close anyway', 31 * 60_000)])).toEqual([])
  })
  it('"don\'t close", another answer or "later" takes it back, a question does not', () => {
    const rows = [ask('Close #1?', [...L, 'Close later'], 9000), me('Close anyway', 8000)]
    expect(got([...rows, me("don't close them yet", 7000)])).toEqual([])
    expect(got([...rows, me('Close later', 7000)])).toEqual([])
    expect(got([...rows, me('U sure no problems left to fix with all the agents?', 7000)])).toEqual([[1]])
  })
})

it('typed words that name agents leave the others out', () => {
  expect(wordsLeaveOut('close #228', 228)).toBe(false)
  expect(wordsLeaveOut('close #228', 300)).toBe(true)
  expect(wordsLeaveOut('close the others, keep #5', 5)).toBe(true)
  expect(wordsLeaveOut('close them all except #4 and #5', 5)).toBe(true)
  expect(wordsLeaveOut('close them', 5)).toBe(false)
})
