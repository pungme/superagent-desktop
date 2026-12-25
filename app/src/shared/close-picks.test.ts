import { describe, it, expect } from 'vitest'
import { agentsToClose, closePicks, type CloseRow } from './close-picks'

const NOW = 1_800_000_000_000
const nums = (t: string): number[] => [...agentsToClose(t)].sort((a, b) => a - b)
const ask = (question: string, labels: string[], ago: number, multiple = false): CloseRow => ({
  from: 'main',
  at: NOW - ago,
  text: `Hm.\n\n\`\`\`ask\n${JSON.stringify({ question, multiple, options: labels.map((label) => ({ label })) })}\n\`\`\``
})
const me = (text: string, ago: number, replyTo?: string): CloseRow => ({ from: 'person', text, at: NOW - ago, replyTo })
const got = (rows: CloseRow[]): number[][] => closePicks(rows, NOW).map((p) => [...p.agents].sort((a, b) => a - b))
const L = ['Keep them open', 'Close anyway']

describe('agentsToClose', () => {
  it('reads lists and ranges', () => {
    expect(nums('Close all (#262, #263, and #270)?')).toEqual([262, 263, 270])
    expect(nums('Close #278 to #281 and #290–#292?')).toEqual([278, 279, 280, 281, 290, 291, 292])
    expect(nums('Close WD-299 (#142)? It has unmerged work.')).toEqual([142])
  })
  it('leaves out who stays and who is only mentioned', () => {
    expect(nums('Close #1, #2 and #3, except #2?')).toEqual([1, 3])
    expect(nums('Close #1 and #2? #3 stays.')).toEqual([1, 2])
    expect(nums('Close #279, the review of #265? It was replaced by #281.')).toEqual([279])
    expect(nums('Close #262? The work of #262 is not on main.')).toEqual([262])
    expect(nums('Close these old reviews?')).toEqual([])
  })
})

describe('closePicks', () => {
  it('a tap is the go for the agents of its own question', () => {
    expect(got([ask('Close #1 and #2?', L, 9000), me('Close anyway', 8000)])).toEqual([[1, 2]])
    expect(got([ask('Close #1 and #2?', ['Keep', 'Close #1 only'], 9000), me('Close #1 only', 8000)])).toEqual([[1]])
  })
  it('the real question of 2026-12-25: several buttons may be picked together', () => {
    const q = ask(
      "Close the 12 reviews (#262, #263, #265, #267, #269, #271, #272, #278 to #282), and release what's now on main?",
      ['Close anyway', 'Release to TestFlight', 'Keep the reviews open'],
      9000,
      true
    )
    const all = [262, 263, 265, 267, 269, 271, 272, 278, 279, 280, 281, 282]
    expect(got([q, me('Close anyway', 8000)])).toEqual([all])
    expect(got([q, me('Close anyway, Release to TestFlight', 8000)])).toEqual([all])
    expect(got([q, me('Release to TestFlight', 8000)])).toEqual([])
    expect(got([q, me('Close anyway, Keep the reviews open', 8000)])).toEqual([])
  })
  it('the quoted question wins over a newer one with the same button', () => {
    const rows = [ask('Close #1?', L, 9000), ask('Close #2?', L, 8000)]
    expect(got([...rows, me('Close anyway', 7000)])).toEqual([[2]])
    expect(got([...rows, me('Close anyway', 7000, 'Close #1?')])).toEqual([[1]])
    expect(got([...rows, me('Close anyway', 7000, 'something else entirely')])).toEqual([])
  })
  it('is no go: typed without a question, another button, merge or discard, half an hour old', () => {
    expect(got([me('Close anyway', 8000)])).toEqual([])
    expect(got([ask('Close #1?', L, 9000), me('Keep them open', 8000)])).toEqual([])
    for (const l of ['Merge and close', 'Close and discard', 'Do not close'])
      expect(got([ask('Close #1?', ['Keep', l], 9000), me(l, 8000)])).toEqual([])
    expect(got([ask('Close #1?', L, 9e6), me('Close anyway', 31 * 60_000)])).toEqual([])
  })
  it('a later "don\'t close" takes it back, a question does not', () => {
    const rows = [ask('Close #1?', L, 9000), me('Close anyway', 8000)]
    expect(got([...rows, me("don't close them yet", 7000)])).toEqual([])
    expect(got([...rows, me('U sure no problems left to fix with all the agents?', 7000)])).toEqual([[1]])
  })
})
