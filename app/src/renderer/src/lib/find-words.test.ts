import { expect, it } from 'vitest'
import { keepWords, lastWords } from './find-words'

it('find words go with their project and no other', () => {
  keepWords('one::chat', 'salary')
  expect(lastWords('one::chat')).toBe('salary')
  expect(lastWords('one::other::t12-ab')).toBe('salary')
  expect(lastWords('two::chat')).toBe('')
  keepWords('two::chat', 'roses')
  expect(lastWords('one::chat')).toBe('salary')
  keepWords('one::chat', '')
  expect(lastWords('one::other')).toBe('')
  expect(lastWords('two::x')).toBe('roses')
})
