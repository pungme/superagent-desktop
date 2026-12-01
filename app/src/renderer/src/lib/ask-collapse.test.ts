import { describe, expect, it } from 'vitest'
import { foldedLine, isFolded, pruneFolded, setFoldedIn } from './ask-collapse'

const q143 = {
  question: 'When should the 40 CI-only MRs (prod jobs only on stable tags) be merged?',
  options: [
    { label: 'Merge now' },
    { label: "After I've read the MRs" },
    { label: 'Close them' }
  ]
}

describe('a question folded for now', () => {
  it('is remembered for that question only', () => {
    const all = setFoldedIn({}, 'c143', q143, true)
    expect(isFolded(all, 'c143', q143)).toBe(true)
    expect(isFolded(all, 'c999', q143)).toBe(false)
    // A new question from the same agent opens out again.
    const next = { ...q143, question: 'Which branch should get the fix?' }
    expect(isFolded(all, 'c143', next)).toBe(false)
    expect(isFolded(setFoldedIn(all, 'c143', q143, false), 'c143', q143)).toBe(false)
  })

  it('reads the same with other quoting or spacing (same signature as the ask links)', () => {
    const all = setFoldedIn({}, 'c143', q143, true)
    expect(isFolded(all, 'c143', { ...q143, question: `  ${q143.question}  ` })).toBe(true)
  })

  it('is forgotten when answered or replaced, and left alone for agents not in view', () => {
    const all = { ...setFoldedIn({}, 'c143', q143, true), other: 'x|y' }
    expect(pruneFolded(all, [{ chatId: 'c143', ask: q143, status: 'needs-you' }])).toBe(all)
    expect(pruneFolded(all, [{ chatId: 'c143', ask: null, status: 'waiting' }])).toEqual({
      other: 'x|y'
    })
    expect(pruneFolded(all, [{ chatId: 'c143', ask: q143, status: 'closed' }])).toEqual({
      other: 'x|y'
    })
  })

  it('shows the question on one line, or the options when there is none', () => {
    expect(foldedLine({ question: 'When\n should  it go?', options: [] })).toBe('When should it go?')
    expect(foldedLine({ question: '', options: [{ label: 'Yes' }, { label: 'No' }] })).toBe(
      'Yes / No'
    )
  })
})
