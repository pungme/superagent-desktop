import { describe, it, expect } from 'vitest'
import {
  askWords,
  checkingLine,
  deletable,
  keepWords,
  rescueName,
  triageHeadline,
  type TriageItem
} from './conductor-triage'

const it_ = (chatId: string, verdict: TriageItem['verdict']): TriageItem => ({
  chatId,
  verdict,
  words: '',
  details: []
})

describe('the words the person reads', () => {
  it('the end state: "Cleared 31 agents. 6 need a quick yes/no."', () => {
    expect(triageHeadline({ cleared: 31, asks: 6, kept: 0 })).toBe(
      'Cleared 31 agents. 6 need a quick yes/no.'
    )
    expect(triageHeadline({ cleared: 1, asks: 1, kept: 0 })).toBe(
      'Cleared 1 agent. 1 needs a quick yes/no.'
    )
    expect(triageHeadline({ cleared: 37, asks: 0, kept: 0 })).toBe('Cleared 37 agents.')
    expect(triageHeadline({ cleared: 0, asks: 0, kept: 2 })).toMatch(/Nothing was safe/)
    expect(triageHeadline({ cleared: 3, asks: 0, kept: 1 })).toBe(
      'Cleared 3 agents. 1 stays for now.'
    )
    expect(triageHeadline({ cleared: 3, asks: 0, kept: 1 })).toBe(
      'Cleared 3 agents. 1 stays for now.'
    )
  })
  it('progress counts the agent being checked', () => {
    expect(checkingLine(0, 37)).toBe('Checking 1 of 37…')
    expect(checkingLine(11, 37)).toBe('Checking 12 of 37…')
    expect(checkingLine(37, 37)).toBe('Checking 37 of 37…')
  })
  it('no jargon: no commit, branch, env, git, main', () => {
    const all = [
      askWords({ files: 3, changes: 1 }),
      askWords({ files: 0, changes: 2 }),
      keepWords('running'),
      keepWords('save-failed'),
      keepWords('shared'),
      keepWords('unreadable'),
      triageHeadline({ cleared: 3, asks: 2, kept: 1 })
    ].join(' ')
    expect(all).not.toMatch(/commit|branch|\.env|\bgit\b|worktree|merge/i)
    expect(askWords({ files: 3, changes: 1 })).toContain('3 files')
    expect(askWords({ files: 1, changes: 1 })).toContain('1 file ')
  })
  it('rescue names are short and safe', () => {
    expect(rescueName(186, 'Ticket start times placeholder')).toBe(
      'rescue/186-ticket-start-times-placeholder'
    )
    expect(rescueName(null, '')).toBe('rescue/agent')
    expect(rescueName(5, 'Ünï ../ bad name!!')).toMatch(/^rescue\/5-[a-z0-9-]+$/)
  })
})

describe('what may go', () => {
  const items = [it_('a', 'clear'), it_('b', 'ask'), it_('c', 'ask'), it_('d', 'keep')]
  it('cleared ones always, asked ones only on a yes, kept ones never', () => {
    expect(deletable(items, {})).toEqual(['a'])
    expect(deletable(items, { b: 'delete', c: 'keep', d: 'delete' })).toEqual(['a', 'b'])
  })
})
