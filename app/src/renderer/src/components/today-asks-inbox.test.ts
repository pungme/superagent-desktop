import { expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { GuardrailAsk } from '../../../preload'

vi.mock('../state', () => ({ useStore: (f: (s: object) => unknown) => f({ resolveGuardrailAsk: () => undefined }) }))
import { TodayAsks } from './TodayAsks'

const LONG = `Send email from kim@lamp.example to jonas@nord.example\nSubject: Norway\n\n${'A line of the mail.\n'.repeat(30)}The last line.`
const html = (card?: GuardrailAsk['card']): string =>
  renderToStaticMarkup(
    createElement(TodayAsks, {
      asks: [{ requestId: 'r', workspaceId: 'w', sessionId: 'c', toolName: 'mcp__cove-browser__mail_send', preview: LONG, kind: 'permission', ...(card ? { card } : {}) }],
      chats: { c: { id: 'c', title: 'Inbox' } },
      project: () => 'Chats',
      onOpen: () => undefined
    })
  )

it('a mail of Inbox stands on Today whole, by its name, with nothing that folds it', () => {
  const out = html({ note: 'This is the whole mail.', says: '', once: 'Inbox' })
  expect(out).toContain('Inbox wants to send')
  expect(out).toContain('This is the whole mail.')
  expect(out).toContain('The last line.')
  expect(out).not.toMatch(/Show all|Show command|Hide command|this turn/)
  expect(out).toContain('Allow')
})
it('any other request keeps its command folded', () => {
  const out = html()
  expect(out).toMatch(/Show (command|all)/)
  expect(out).not.toContain('The last line.')
})
