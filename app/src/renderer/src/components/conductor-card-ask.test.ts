import { describe, it, expect } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ConductorCardAsk } from './ConductorCardAsk'
import { pendingAsk } from '../../../shared/ask-block'
import type { ConductorSession } from '../../../shared/conductor'

type Card = Pick<ConductorSession, 'chatId' | 'ask' | 'approval' | 'check' | 'status'>
const noop = (): void => undefined
const html = (s: Card, extra: { sent?: string; failed?: string; compact?: boolean } = {}): string =>
  renderToStaticMarkup(createElement(ConductorCardAsk, { s, onDecide: noop, onCheck: noop, ...extra }))
const card = (reply: string, extra: Partial<Card> = {}): Card => ({
  chatId: 'a',
  status: 'needs-you',
  ask: pendingAsk(reply) ?? undefined,
  ...extra
})
const ASK =
  'Done with the load gate.\n\n```ask\n{"question":"Wire in #129\'s gate myself?","options":[{"label":"Yes, watch main and wire it in"},{"label":"Leave it on the board"}]}\n```'

describe('an agent’s card only points to the one place that decides (2026-12-30)', () => {
  for (const compact of [false, true])
    it(`a question is one line and Decide, never its options${compact ? ' (compact column)' : ''}`, () => {
      const out = html(card(ASK), { compact })
      expect(out).toContain('Wire in #129&#x27;s gate myself?')
      expect(out).toContain('Decide')
      expect(out).not.toContain('Leave it on the board')
      expect(out).not.toContain('easy-choice')
    })

  it('a permission and a key too: no Allow on the card', () => {
    const key = html({
      chatId: 'a',
      status: 'needs-you',
      approval: {
        requestId: 'gate-1',
        toolName: 'mcp__cove-browser__run_with_key',
        preview: 'Use the key “mailer-test” in:\n/usr/bin/python3 x.py',
        openOnly: true
      }
    })
    expect(key).toContain('To use the key “mailer-test”')
    expect(key).not.toMatch(/Allow|python3/)
    const run = html({
      chatId: 'a',
      status: 'needs-you',
      approval: { requestId: 'gate-2', toolName: 'Bash', preview: 'git push' }
    })
    expect(run).toContain('git push')
    expect(run).not.toContain('Allow')
  })

  it('a plain-text question is not a request', () => {
    expect(pendingAsk('Pushed.\n\nShall I cut a beta?')).toBeNull()
    expect(html(card('Pushed.\n\nShall I cut a beta?'))).toBe('')
  })

  it('once answered the card says what was sent', () => {
    const out = html({ ...card(ASK), ask: undefined, status: 'working' }, { sent: 'Leave it on the board' })
    expect(out).toContain('Sent: Leave it on the board')
    expect(out).not.toContain('Decide')
  })

  it('a send that failed says why and still leads to the decision', () => {
    const out = html(card(ASK), { failed: 'the agent could not be reached' })
    expect(out).toContain('Not sent: the agent could not be reached')
    expect(out).toContain('Decide')
  })

  it('nothing to decide: a quiet "Check this agent" link in the list, nothing in the compact one', () => {
    const s: Card = { chatId: 'a', status: 'idle', check: 'it needs a decision from you' }
    expect(html(s)).toContain('Check this agent')
    expect(html(s, { compact: true })).toBe('')
  })
})
