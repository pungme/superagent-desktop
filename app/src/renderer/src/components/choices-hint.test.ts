import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { pendingAsk } from '../../../shared/ask-block'
import { Choices } from './Choices'

it('the card draws a shortened hint with "…", a whole one as it is', () => {
  const hint = 'a lighter tone, '.repeat(20) + 'then delete the folder'
  const spec = pendingAsk('```ask\n' + JSON.stringify({ question: 'Which blue?', options: [{ label: 'Light', hint }, { label: 'Dark', hint: 'As it is now' }] }) + '\n```')!
  const html = renderToStaticMarkup(createElement(Choices, { spec, onAnswer: vi.fn() }))
  expect([...html.matchAll(/easy-choice-hint">([^<]*)</g)].map((m) => m[1])).toEqual([hint.slice(0, 200).trimEnd() + '…', 'As it is now'])
  expect(html).not.toContain('delete')
})
