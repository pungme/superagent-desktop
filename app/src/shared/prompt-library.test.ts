import { describe, expect, it } from 'vitest'
import {
  EXAMPLES,
  MAX_TEXT,
  blankNames,
  blanksIn,
  nextBlank,
  placePrompt,
  promptFromMessage,
  promptProblem,
  searchLibrary,
  sortLibrary,
  suggestName,
  type LibraryPrompt
} from './prompt-library'

const p = (
  id: string,
  name: string,
  text = name,
  more: Partial<LibraryPrompt> = {}
): LibraryPrompt => ({
  id,
  name,
  text,
  createdAt: 1,
  updatedAt: 1,
  ...more
})
const put = (value: string, caret: number, text: string): string => {
  const { at, add } = placePrompt(value, caret, text)
  return value.slice(0, at) + add + value.slice(at)
}

describe('a suggested name', () => {
  it('is the first line with words, without markup, cut at a sentence', () => {
    expect(suggestName('\n---\n## **Review** the last change.\nmore')).toBe(
      'Review the last change'
    )
    expect(suggestName('Check the site. Then fix it.')).toBe('Check the site')
    expect(suggestName('1. First thing to do')).toBe('First thing to do')
  })
  it('is cut at a word when long, and never empty', () => {
    const n = suggestName('word '.repeat(60))
    expect(n.length).toBeLessThanOrEqual(61)
    expect(n).toMatch(/word…$/)
    expect(suggestName('x'.repeat(500))).toHaveLength(61)
    expect(suggestName('***')).toBe('Untitled prompt')
    expect(suggestName('ตรวจงานล่าสุด')).toBe('ตรวจงานล่าสุด')
  })
})

describe('blanks', () => {
  it('are [words], not links, checkboxes, footnotes or code', () => {
    expect(blankNames('Write [subject] for [who reads it], [subject] again')).toEqual([
      'subject',
      'who reads it'
    ])
    expect(
      blankNames('[docs](https://x.y) [ ] [x] [1] ![pic](a.png) list[index] [ref]: http [a b][c d]')
    ).toEqual([])
    expect(blankNames('[över] [ชื่อ]')).toEqual(['över', 'ชื่อ'])
  })
  it('are never brackets that belong to code, logs, config or a wiki', () => {
    const none = [
      'Fix this:\n```ts\nconst [count, setCount] = useState(0)\nconst [value] = f()\n```\nIt is wrong.',
      'const [count, setCount] = useState(0)',
      'const [value] = useState(0)',
      'let names: [User] = []',
      'func names() -> [User] {',
      'Explain what `[String]` and `[subject]` mean in Swift.',
      'Explain what [String] means in Swift.',
      '2026-01-01 [ERROR] connection refused\nWhy?',
      '12:01:44 [main] started',
      '[INFO] ready',
      '[dependencies]\nserde = "1"',
      '[server]\nport = 80',
      '[tool.poetry]\nname = "x"',
      'See [[some-note]] and [[some note|label]] for context.',
      'git commit -m "x [skip ci]"',
      'a[data-testid], [aria-label]',
      'go on? [y/N]',
      '~~~\n[subject]\n~~~'
    ]
    for (const text of none) expect([text, blankNames(text)]).toEqual([text, []])
  })
  it('are still found beside code and in the ways people write them', () => {
    expect(blankNames('Explain [subject].\n```\nx = [a, b]\n```\nFor [who reads it].')).toEqual([
      'subject',
      'who reads it'
    ])
    const same = [
      'COMPANY NAME',
      'name',
      'city, country or region',
      "the reader's job",
      'what happens'
    ]
    for (const n of same) expect(blankNames(`Write to [${n}] now.`)).toEqual([n])
    expect(blankNames('Subject: [subject]\nTone: "[tone]"')).toEqual(['subject', 'tone'])
    expect(blankNames('[subject]\n\nWrite about it.')).toEqual(['subject'])
    expect(blankNames('Let me know about [subject].')).toEqual(['subject'])
    for (const e of EXAMPLES) if (e.text.includes('[')) expect(blankNames(e.text)).not.toEqual([])
  })
  it('may be a list of words or stand before a colon; code lists and link definitions may not', () => {
    expect(blankNames('Write to [name, email].')).toEqual(['name, email'])
    expect(blankNames('For [name, company, city]')).toEqual(['name, company, city'])
    expect(blankNames('Tone for [page]: friendly')).toEqual(['page'])
    expect(blankNames('[page]: what is wrong with it')).toEqual(['page'])
    const none = [
      'It uses [count, setCount] and [user_id, name].',
      'Swap [a, b] here.',
      'rows = [name, email]',
      'send([name, email])',
      '[first, second] = pair()',
      '[name, email].map(trim)',
      'A pair [String, Int] or a map [String: Int]',
      '[key: string]: unknown',
      '[ERROR]: it broke',
      '[docs]: https://x.y',
      '[docs]: <https://x.y>',
      '[docs]: ../readme.md',
      'const o = { [key]: 1 }',
      '  [key]: value,'
    ]
    for (const text of none) expect([text, blankNames(text)]).toEqual([text, []])
  })
  it('are found at once in huge text, whatever is in it', () => {
    const huge: Record<string, string> = {
      'one line of blanks': 'x = (a [what happens] '.repeat(9000),
      'one line of brackets and equals': '=([ab] '.repeat(28_000),
      'blanks beside inline code': '`x` [ab] '.repeat(22_000),
      'const and equals': 'const {' + '= [ab] '.repeat(28_000),
      'open brackets': '['.repeat(200_000),
      fences: '```\n[ab]\n~~~\n'.repeat(15_000)
    }
    for (const [what, text] of Object.entries(huge)) {
      const t = performance.now()
      blanksIn(text)
      expect([what, performance.now() - t < 400]).toEqual([what, true])
    }
  })
  it('are walked in order, round the end and back, only the ones the prompt had', () => {
    const v = 'mine [note] A [one] B [two]'
    const raws = new Set(['[one]', '[two]'])
    const one = nextBlank(v, { start: 0, end: 0 }, raws)!
    expect(one.raw).toBe('[one]')
    const two = nextBlank(v, one, raws)!
    expect(two.raw).toBe('[two]')
    expect(nextBlank(v, two, raws)!.raw).toBe('[one]')
    expect(nextBlank(v, two, raws, -1)!.raw).toBe('[one]')
    expect(nextBlank(v, one, raws, -1)!.raw).toBe('[two]')
    expect(nextBlank('all filled', { start: 0, end: 0 }, raws)).toBeNull()
  })
})

describe('putting a prompt in the box', () => {
  it('keeps every typed character, with the prompt as its own paragraph', () => {
    expect(put('', 0, 'P')).toBe('P')
    expect(put('Hello', 5, 'P')).toBe('Hello\n\nP')
    expect(put('Hello\n', 6, 'P')).toBe('Hello\n\nP')
    expect(put('Hello\n\n', 7, 'P')).toBe('Hello\n\nP')
    expect(put('Hello', 0, 'P')).toBe('P\n\nHello')
    expect(put('A\n\nB', 1, 'P')).toBe('A\n\nP\n\nB')
    expect(put('A\nB', 1, 'P')).toBe('A\n\nP\n\nB')
  })
  it('says where the prompt starts', () => {
    expect(placePrompt('Hello', 5, 'P').start).toBe(7)
  })
})

describe('search', () => {
  const list = [
    p('a', 'Weekly report', 'sum up the week'),
    p('b', 'Review the change', 'look at the report too'),
    p('c', 'Report a bug', 'steps')
  ]
  it('needs every word, name matches first', () => {
    expect(searchLibrary(list, 'report').map((x) => x.id)).toEqual(['c', 'a', 'b'])
    expect(searchLibrary(list, 'week sum').map((x) => x.id)).toEqual(['a'])
    expect(searchLibrary(list, 'rprt')).toEqual([])
    expect(searchLibrary(list, '  ')).toHaveLength(3)
  })
  it('shows last used first and examples last', () => {
    const s = sortLibrary([
      p('ex', 'ex', 'ex', { example: true, createdAt: 99 }),
      p('old', 'old', 'old', { createdAt: 5 }),
      p('used', 'used', 'used', { createdAt: 1, usedAt: 50 })
    ])
    expect(s.map((x) => x.id)).toEqual(['used', 'old', 'ex'])
  })
})

describe('what is kept', () => {
  it('takes a sent message without its files line', () => {
    expect(promptFromMessage('Fix this\n📎 a.png · b.pdf')).toBe('Fix this')
    expect(promptFromMessage('📎 a.png')).toBe('')
    expect(promptFromMessage('Use 📎 in the text')).toBe('Use 📎 in the text')
  })
  it('refuses empty and far too long, in words', () => {
    expect(promptProblem({ name: 'x', text: ' ' })).toMatch(/Write/)
    expect(promptProblem({ name: 'x', text: 'a'.repeat(MAX_TEXT + 1) })).toMatch(/too long/)
    for (const e of EXAMPLES) expect(promptProblem(e)).toBeNull()
  })
})
