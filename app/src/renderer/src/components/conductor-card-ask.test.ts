import { describe, it, expect } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ConductorCardAsk } from './ConductorCardAsk'
import { openQuestion } from '../../../shared/ask-block'
import type { ConductorSession } from '../../../shared/conductor'

type Card = Pick<ConductorSession, 'chatId' | 'ask' | 'approval' | 'check' | 'status'>
const noop = (): void => undefined
const html = (s: Card): string =>
  renderToStaticMarkup(
    createElement(ConductorCardAsk, { s, onAnswer: noop, onReply: noop, onCheck: noop })
  )
const card = (reply: string, extra: Partial<Card> = {}): Card => ({
  chatId: 'a',
  status: 'needs-you',
  ask: openQuestion(reply) ?? undefined,
  ...extra
})

describe('the card shows the action, never a bare Needs you', () => {
  it('an ask block renders its options as buttons, no Reply', () => {
    const out = html(
      card(
        'Done with the load gate.\n\n```ask\n{"question":"Wire in #129\'s gate myself?","options":[{"label":"Yes, watch main and wire it in"},{"label":"Leave it on the board"}]}\n```'
      )
    )
    expect(out).toContain('Wire in #129&#x27;s gate myself?')
    expect(out).toContain('Yes, watch main and wire it in')
    expect(out).toContain('Leave it on the board')
    expect(out).not.toContain('conductor-card-reply')
  })

  it('a plain-text yes/no question becomes Yes / No and Reply', () => {
    const out = html(card('Merged to main.\n\nWant me to cut a beta with it?'))
    expect(out).toContain('Want me to cut a beta with it?')
    expect(out).toContain('Yes, go ahead')
    expect(out).toContain('>No<')
    expect(out).toContain('data-testid="conductor-card-reply"')
  })

  it('an open plain-text question still gets a Reply button', () => {
    const out = html(card('Both work.\n\nWhich spacing do you want, 8 or 12 px?'))
    expect(out).toContain('Which spacing do you want, 8 or 12 px?')
    expect(out).toContain('Reply…')
  })

  it('nothing to click: a quiet "Check this agent" link, not amber', () => {
    const out = html({ chatId: 'a', status: 'idle', check: 'it needs a decision from you' })
    expect(out).toContain('Check this agent')
    expect(out).not.toContain('cr-question')
    expect(html({ chatId: 'a', status: 'idle' })).toBe('')
  })

  it('an approval has its own Approve / Deny row: nothing extra here', () => {
    expect(
      html(
        card('Shall I push?', {
          approval: { requestId: 'r', preview: 'git push' }
        })
      )
    ).toBe('')
  })
})
