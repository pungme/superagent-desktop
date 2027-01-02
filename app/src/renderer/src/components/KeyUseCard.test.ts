import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { GuardrailAsk } from '../../../preload'
import { shortUse } from '../../../shared/keys'
import { isPointerClick, keyAtKeyCard, keyUseOf } from '../lib/key-use'
import { KeyUseCard } from './KeyCard'

const ask = (args: string[], code = true): GuardrailAsk => ({
  requestId: 'gate-1',
  workspaceId: 'w',
  sessionId: 'c',
  toolName: 'mcp__cove-browser__run_with_key',
  kind: 'login',
  preview: `Use the key “k” in:\n/usr/bin/python3 ${args.join(' ')}\n\nRuns in /p`,
  card: {
    note: 'THE WHOLE NOTE',
    says: 'a test',
    always: 'THE WHOLE ALWAYS',
    hour: 'THE WHOLE HOUR',
    short: shortUse(
      [{ key: 'k', as: 'env', env: 'K' }],
      [{ argv: ['/usr/bin/python3', ...args], path: '/usr/bin/python3' }],
      '/p',
      { home: '/Users/x', code, always: 'script', hour: true }
    )
  }
})
const draw = (a: GuardrailAsk): string =>
  renderToStaticMarkup(
    createElement(KeyUseCard, { ask: a, agentName: 'Claude', onAnswer: vi.fn() })
  )
const button = (html: string, id: string): string =>
  new RegExp(`<button[^>]*data-testid="${id}"[^>]*>`).exec(html)![0]

describe('the key card', () => {
  it('is out of bounds for computer use, and its warning shows without a click', () => {
    const html = draw(ask(['/a/b/c/d/run.py']))
    expect(html).toMatch(/data-agent-off=""[^>]*data-agent-pending=""/)
    expect(html).toContain('an agent may have written')
    expect(html).toContain('Only the script’s folder is checked')
    expect(html).toContain('only in this conversation, even when its code or files change')
    expect(html).toContain('/a/b/c/d/run.py')
    expect(html).not.toContain('THE WHOLE')
  })
  it('without an "Always" it says why up front; with one there is nothing to explain', () => {
    const a = ask(['x.py'])
    expect(draw(a)).not.toContain('key-use-no-always')
    a.card = { ...a.card!, always: undefined, noAlways: 'WHY NOT ALWAYS', short: { ...a.card!.short!, always: undefined } }
    const html = draw(a)
    expect(html).toContain('WHY NOT ALWAYS')
    expect(html).not.toContain('data-testid="key-use-always"')
  })
  it('takes no yes in its first moment; No is always there', () => {
    const html = draw(ask(['x.py']))
    expect(button(html, 'key-use-once')).toContain('disabled')
    expect(button(html, 'key-use-always')).toContain('disabled')
    expect(button(html, 'key-use-hour')).toContain('disabled')
    expect(button(html, 'key-use-deny')).not.toContain('disabled')
  })
  it('the end that must be seen holds "Runs in …" too, also with text around the key', () => {
    const rows = draw(ask(['x.py']))
    expect(rows).toMatch(/<dl[^>]*data-key-end=""/)
    const a = ask(['x.py'])
    a.card!.short = shortUse(
      [{ key: 'k', as: 'env', env: 'K', template: 'Bearer {key}' }],
      [{ argv: ['/usr/bin/curl', 'https://a.example'], path: '/usr/bin/curl' }],
      '/p',
      { home: '/Users/x', code: false }
    )
    expect(a.card!.short.rows).toBeUndefined()
    const html = draw(a)
    expect(html.match(/data-key-end/g)).toHaveLength(1)
    // On that line itself, not on the box around it: the box ends lower, and part of the line would do.
    expect(html).toMatch(/<p[^>]*data-testid="key-use-where"[^>]*data-key-end=""[^>]*>[^<]*Runs in/)
  })
  it('a command too long for it says so', () => {
    const html = draw(ask(Array.from({ length: 80 }, (_, i) => `word${i}`)))
    expect(html).toContain('Show all of the command')
    expect(button(html, 'key-use-once')).toContain('Show all of the command first')
    expect(button(html, 'key-use-hour')).toContain('Show all of the command first')
  })
  it('the reason is on the card itself, once, tied to every locked yes, with the button that opens the text', () => {
    const html = draw(ask(Array.from({ length: 80 }, (_, i) => `word${i}`)))
    expect(html.match(/See all of it before you allow\./g)).toHaveLength(1)
    const id = /<span id="([^"]+)"[^>]*data-testid="key-use-gate-why"/.exec(html)![1]
    for (const b of ['key-use-once', 'key-use-always', 'key-use-hour', 'key-use-more'])
      expect(button(html, b)).toContain(`aria-describedby="${id}"`)
    expect(html.match(/data-testid="key-use-more"/g)).toHaveLength(1)
    expect(button(html, 'key-use-more')).not.toContain('disabled')
    expect(button(html, 'key-use-deny')).not.toContain('aria-describedby')
  })
  it('a command that is whole on the card has no such line', () => {
    const html = draw(ask(['x.py']))
    expect(html).not.toContain('key-use-gate')
    expect(button(html, 'key-use-once')).not.toContain('aria-describedby')
  })
})

it('a yes is a press of the mouse: not Return or Space on the button, not a script', () => {
  expect(isPointerClick({ isTrusted: true, detail: 1 })).toBe(true)
  // What a browser reports for Return or Space on a focused button.
  expect(isPointerClick({ isTrusted: true, detail: 0 })).toBe(false)
  expect(isPointerClick({ isTrusted: false, detail: 1 })).toBe(false)
  expect(isPointerClick({ isTrusted: false, detail: 0 })).toBe(false)
})

it('no key of the strip answers it, ⌘⏎ included', () => {
  for (const here of [true, false])
    for (const a of ['approve', 'deny', 'inspect', 'prev', 'next'] as const)
      expect(['say-click', 'inspect', 'prev', 'next', null]).toContain(keyAtKeyCard(a, here))
  expect(keyAtKeyCard('approve', true)).toBe('say-click')
  expect(keyAtKeyCard('deny', true)).toBeNull()
})

describe('which request gets it outside the agent’s chat', () => {
  const use = ask(['x.py'])
  const at = (toolName: string, requestId = 'gate-1'): Parameters<typeof keyUseOf>[1] => ({
    requestId,
    toolName,
    preview: ''
  })
  it('the use of a key, by its own id; not the box, a login or one this window never got', () => {
    expect(keyUseOf([use], at(use.toolName))).toBe(use)
    expect(keyUseOf([use], at(use.toolName, 'gate-2'))).toBeUndefined()
    expect(
      keyUseOf([{ ...use, kind: 'key' }], at('mcp__cove-browser__ask_for_key'))
    ).toBeUndefined()
    expect(
      keyUseOf([{ ...use, card: undefined }], at('mcp__cove-browser__sign_in'))
    ).toBeUndefined()
    expect(keyUseOf([use], undefined)).toBeUndefined()
  })
})
