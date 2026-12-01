import { describe, it, expect } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ConductorCardAsk } from './ConductorCardAsk'
import { pendingAsk } from '../../../shared/ask-block'
import type { ConductorSession } from '../../../shared/conductor'

type Card = Pick<ConductorSession, 'chatId' | 'ask' | 'askImages' | 'approval' | 'check' | 'status'>
const noop = (): void => undefined
const html = (
  s: Card,
  extra: {
    sent?: string
    failed?: string
    compact?: boolean
    onOpenImage?: (src: string) => void
  } = {}
): string =>
  renderToStaticMarkup(
    createElement(ConductorCardAsk, { s, onAnswer: noop, onCheck: noop, ...extra })
  )
const card = (reply: string, extra: Partial<Card> = {}): Card => ({
  chatId: 'a',
  status: 'needs-you',
  ask: pendingAsk(reply) ?? undefined,
  ...extra
})
const ASK =
  'Done with the load gate.\n\n```ask\n{"question":"Wire in #129\'s gate myself?","options":[{"label":"Yes, watch main and wire it in"},{"label":"Leave it on the board"}]}\n```'

describe('the card answers from the Conductor list (2026-11-30)', () => {
  it('an ask block shows its question, its options as buttons, and Other… for your own answer', () => {
    const out = html(card(ASK))
    expect(out).toContain('Wire in #129&#x27;s gate myself?')
    expect(out).toContain('Yes, watch main and wire it in')
    expect(out).toContain('Leave it on the board')
    expect(out).toContain('data-testid="choices-other"')
    expect(out).not.toContain('Reply')
  })

  it('the compact column gets the same options', () => {
    const out = html(card(ASK), { compact: true })
    expect(out).toContain('cr-question compact')
    expect(out).toContain('Leave it on the board')
    expect(out).toContain('choices-other')
  })

  it('a plain-text question is not a request: nothing to answer on the card', () => {
    expect(pendingAsk('Pushed.\n\nShall I cut a beta?')).toBeNull()
    expect(html(card('Pushed.\n\nShall I cut a beta?'))).toBe('')
  })

  it('once answered the card says what was sent, not the options', () => {
    const out = html(
      { ...card(ASK), ask: undefined, status: 'working' },
      { sent: 'Leave it on the board' }
    )
    expect(out).toContain('Sent: Leave it on the board')
    expect(out).not.toContain('easy-choice')
  })

  it('a send that failed keeps the options and says why', () => {
    const out = html(card(ASK), { failed: 'the agent could not be reached' })
    expect(out).toContain('Not sent: the agent could not be reached')
    expect(out).toContain('Leave it on the board')
  })

  it('nothing to click: a quiet "Check this agent" link in the list, nothing in the compact one', () => {
    const s: Card = { chatId: 'a', status: 'idle', check: 'it needs a decision from you' }
    expect(html(s)).toContain('Check this agent')
    expect(html(s, { compact: true })).toBe('')
    expect(html({ chatId: 'a', status: 'idle' })).toBe('')
  })

  it('a permission keeps its own Allow / Deny row: nothing extra here', () => {
    expect(html(card(ASK, { approval: { requestId: 'r', preview: 'git push' } }))).toBe('')
  })

  it('a question can be put aside with Not now, which sends nothing', () => {
    const out = html(card(ASK))
    expect(out).toContain('data-testid="conductor-ask-dismiss"')
    expect(out).toContain('Not now')
  })
})

describe('the question shows the pictures that go with it (2026-12-01, #240)', () => {
  const pics = [
    { src: '/m/before.png', alt: 'Before' },
    { src: '/m/after.png', alt: 'After' }
  ]
  it('above the question, with captions', () => {
    const out = html(card(ASK, { askImages: pics }), { onOpenImage: noop })
    expect(out).toContain('data-testid="ask-images"')
    expect(out.indexOf('ask-images')).toBeLessThan(out.indexOf('easy-choices-q'))
    expect(out).toContain('<figcaption title="Before">Before</figcaption>')
    expect(out.match(/data-testid="ask-image"/g)).toHaveLength(2)
  })
  it('more than four: three and "+N more"', () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ src: `/m/${i}.png` }))
    const out = html(card(ASK, { askImages: many }), { onOpenImage: noop })
    expect(out.match(/data-testid="ask-image"/g)).toHaveLength(3)
    expect(out).toContain('+5 more')
  })
  it('a question with no pictures is unchanged', () => {
    expect(html(card(ASK), { onOpenImage: noop })).toBe(html(card(ASK)))
  })
})
