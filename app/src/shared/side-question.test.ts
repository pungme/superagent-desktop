import { describe, expect, it } from 'vitest'
import { SIDE_QUESTION_RULE, sideQuestionPrompt } from './side-question'
import { JUDGEMENT_PROMPT } from './conductor'

describe('side question to an agent (2026-12-11)', () => {
  const p = sideQuestionPrompt(
    { name: '#377 Seamless Windows first run', brief: 'Bundle Git for Windows', recent: 'pushed b5d31c41 to main', live: 'working (build)' },
    'did you push the Git download change?'
  )
  it('is read-only and answers only from the material', () => {
    expect(p).toMatch(/cannot act: no tools/)
    expect(p).toMatch(/Not in its conversation: ask it\./)
    expect(p).toMatch(/pushed b5d31c41/)
    expect(p).toMatch(/Side question: did you push/)
  })
  it('keeps a long conversation to its newest end', () => {
    const long = 'x'.repeat(20000) + 'NEWEST'
    expect(sideQuestionPrompt({ name: 'a', brief: '', recent: long, live: '' }, 'q?? ').includes('NEWEST')).toBe(true)
    expect(sideQuestionPrompt({ name: 'a', brief: '', recent: long, live: '' }, 'q?? ').length).toBeLessThan(9000)
  })
  it('the prompt tells the Conductor to ask before it reports', () => {
    expect(JUDGEMENT_PROMPT).toContain(SIDE_QUESTION_RULE)
    expect(SIDE_QUESTION_RULE).toMatch(/BEFORE you report or decide/)
  })
})
