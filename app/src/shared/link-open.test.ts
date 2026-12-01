import { describe, expect, it } from 'vitest'
import { agentBrowserOf, isWebLink, linkAction, linkTargetOf, splitLinks } from './link-open'

const click = (href: string, extra: Partial<Parameters<typeof linkAction>[0]> = {}): string =>
  linkAction({ href, meta: false, target: 'pane', hasPane: true, ...extra })

describe('link-open', () => {
  it('defaults: Superagent browser for links and for agents (existing users too)', () => {
    expect(linkTargetOf(undefined)).toBe('pane')
    expect(linkTargetOf(null)).toBe('pane')
    expect(linkTargetOf('junk')).toBe('pane')
    expect(linkTargetOf('system')).toBe('system')
    expect(agentBrowserOf(undefined)).toBe('builtin')
    expect(agentBrowserOf('brave')).toBe('builtin')
    expect(agentBrowserOf('yours')).toBe('yours')
  })

  it('a clicked web link opens in the pane, localhost previews too', () => {
    expect(click('https://example.com/a?b=1')).toBe('pane')
    expect(click('http://localhost:5173/')).toBe('pane')
    expect(click('http://127.0.0.1:3000/x')).toBe('pane')
  })

  it('⌘-click, the setting, or no pane sends it to the system browser', () => {
    expect(click('https://example.com', { meta: true })).toBe('system')
    expect(click('https://example.com', { target: 'system' })).toBe('system')
    expect(click('https://example.com', { hasPane: false })).toBe('system')
  })

  it('mailto:, file: and deep links keep their own handling', () => {
    for (const href of [
      'mailto:someone@example.com',
      'file:///Users/me/a.pdf',
      'vscode://file/a.ts',
      'x-apple.systempreferences:com.apple.preference.security',
      'slack://open',
      '#section',
      '',
      'not a url'
    ])
      expect(click(href)).toBe('default')
    expect(isWebLink('https://')).toBe(false)
  })
})

describe('splitLinks', () => {
  it('cuts addresses out of a question, leaving the sentence punctuation', () => {
    expect(splitLinks('Look at https://example.com/a?b=1. OK?')).toEqual([
      { text: 'Look at ' },
      { text: 'https://example.com/a?b=1', href: 'https://example.com/a?b=1' },
      { text: '. OK?' }
    ])
    expect(splitLinks('(see http://localhost:5173/x)')).toEqual([
      { text: '(see ' },
      { text: 'http://localhost:5173/x', href: 'http://localhost:5173/x' },
      { text: ')' }
    ])
    expect(splitLinks('no links here')).toEqual([{ text: 'no links here' }])
    expect(splitLinks('mailto:a@b.c stays text')).toEqual([{ text: 'mailto:a@b.c stays text' }])
  })
})
