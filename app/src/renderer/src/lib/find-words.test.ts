import { expect, it } from 'vitest'
import { noteIncognito } from './incognito-storage'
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

it('what is looked for in an incognito chat stays in that chat', () => {
  noteIncognito('secret')
  keepWords('three::chat', 'garden')
  keepWords('three::secret::t2', 'clinic')
  expect(lastWords('three::secret')).toBe('clinic')
  expect(lastWords('three::chat')).toBe('garden')
  expect(lastWords('three')).toBe('garden')
})
