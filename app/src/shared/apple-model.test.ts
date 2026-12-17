import { describe, expect, it } from 'vitest'
import { cleanAppleTitle, clipForOnDevice, mayAnswerDirectly, parseQuick } from './apple-model'

describe('cleanAppleTitle', () => {
  it('takes the first line without quotes, label or end punctuation', () => {
    expect(cleanAppleTitle('Header Overflow Fix')).toBe('Header Overflow Fix')
    expect(cleanAppleTitle('"Fix the sidebar header."\n')).toBe('Fix the sidebar header')
    expect(cleanAppleTitle('Title: **Login page crash**')).toBe('Login page crash')
  })
  it('refuses what is not a title', () => {
    expect(cleanAppleTitle('')).toBeNull()
    expect(cleanAppleTitle("I'm sorry, I can't help with that")).toBeNull()
    expect(cleanAppleTitle('As an AI language model I do not')).toBeNull()
    expect(cleanAppleTitle('one two three four five six seven eight nine ten eleven')).toBeNull()
    expect(cleanAppleTitle('x'.repeat(81))).toBeNull()
  })
})

describe('clipForOnDevice', () => {
  it('keeps short text and cuts the middle of long text', () => {
    expect(clipForOnDevice('short')).toBe('short')
    const long = 'A'.repeat(5000) + 'B'.repeat(5000)
    const cut = clipForOnDevice(long, 1000)
    expect(cut.length).toBeLessThanOrEqual(1000)
    expect(cut.startsWith('A')).toBe(true)
    expect(cut.endsWith('B')).toBe(true)
    expect(cut).toContain('[…]')
  })
})

describe('parseQuick', () => {
  it('reads an answer', () => {
    expect(parseQuick('ANSWER: Berlin is in Central European Time.')).toEqual({
      kind: 'answer',
      text: 'Berlin is in Central European Time.'
    })
  })
  it('reads what the agent is about to do, as a status line', () => {
    expect(parseQuick('DOING: looking at the header overlap.')).toEqual({
      kind: 'doing',
      text: 'Looking at the header overlap…'
    })
    expect(parseQuick('**DOING**: Checking your calendar')?.text).toBe('Checking your calendar…')
  })
  it('drops anything else, and answers the model is unsure of', () => {
    expect(parseQuick('Sure! Here is what I think')).toBeNull()
    expect(parseQuick('ANSWER: I cannot know that without the screen')).toBeNull()
    expect(parseQuick('ANSWER: ' + 'x'.repeat(401))).toBeNull()
    expect(parseQuick('DOING: ' + 'word '.repeat(20))).toBeNull()
    expect(parseQuick(null)).toBeNull()
  })
})

describe('mayAnswerDirectly', () => {
  it('allows a general question', () => {
    for (const q of [
      'What time zone is Berlin in?',
      'How many days are in a leap year?',
      'What does HTTP 404 mean?',
      'Convert 30 degrees Celsius to Fahrenheit'
    ])
      expect(mayAnswerDirectly(q), q).toBe(true)
  })
  it("refuses what needs the screen, the person's things, the date, or is a request to act", () => {
    for (const q of [
      'Why is this build failing?',
      'What is on my calendar today?',
      'Tidy my Downloads folder',
      'Open the wepush ticket WD-412 and summarise it',
      'Fix the header overlap in the sidebar',
      'Reply to the last email from Laci',
      'What is the weather in Berlin?',
      'What does it say here?',
      'Who won the game last night? latest score'
    ])
      expect(mayAnswerDirectly(q), q).toBe(false)
  })
})
