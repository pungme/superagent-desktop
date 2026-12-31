import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Decision } from '../../../shared/decisions'
import { GUARD_WHY } from './ApprovalAsk'
import { Request } from './DecisionCard'

const noop = (): void => undefined
const html = (guard: boolean, over: Partial<Decision> = {}, held?: string): string =>
  renderToStaticMarkup(
    createElement(Request, {
      d: {
        id: 'a:g1', kind: 'permission', chatId: 'c', title: 'The Conductor', ticket: null, main: true, updatedAt: 1,
        approval: { requestId: 'g1', preview: 'rm -rf build/old', toolName: 'Bash', ...(held ? { held } : {}) },
        ...over
      } as Decision,
      guard, open: false, onOpen: noop, buttons: null
    })
  )

describe('a request the injection check held says why, in the one card', () => {
  it('the Conductor’s own and an agent’s, with Auto-allow off', () => {
    expect(html(true)).toContain(GUARD_WHY)
    expect(html(true, { main: undefined, title: 'Shorter checkout', ticket: 219 })).toContain(GUARD_WHY)
  })
  it('with Auto-allow on as well, next to why that did not answer', () => {
    const out = html(true, {}, 'Auto-allow never skips that check.')
    expect(out).toContain(GUARD_WHY)
    expect(out).toContain('Auto-allow is on, but this one waits for you.')
  })
  it('shows its command from the start, unless the person closed it; an ordinary one keeps it folded', () => {
    const of = (guard: boolean, open?: boolean): string =>
      renderToStaticMarkup(
        createElement(Request, {
          d: { id: 'a:g1', kind: 'permission', chatId: 'c', title: 'x', ticket: 1, updatedAt: 1,
            approval: { requestId: 'g1', preview: 'rm -rf build/old', toolName: 'Bash' } } as Decision,
          guard, open, onOpen: noop, buttons: null
        })
      )
    expect(of(true)).toContain('data-testid="approval-command"')
    expect(of(true)).toContain('Hide command')
    expect(of(true, false)).not.toContain('data-testid="approval-command"')
    expect(of(false)).not.toContain('data-testid="approval-command"')
  })
  it('held: every command is in sight, nothing behind Show all; an ordinary one still folds', () => {
    const of = (guard: boolean): string =>
      renderToStaticMarkup(
        createElement(Request, {
          d: { id: 'a:g1', kind: 'permission', chatId: 'c', title: 'x', ticket: 1, updatedAt: 1,
            approval: { requestId: 'g1', preview: 'cp -R a b\nrm -rf a\nnpm run build\nnpm run send', toolName: 'Bash' } } as Decision,
          guard, open: true, onOpen: noop, buttons: null
        })
      )
    expect(of(true)).toMatch(/apx-cmd-wrap open whole/)
    expect(of(true)).toContain('npm run send')
    expect(of(true)).not.toContain('Show all')
    expect(of(false)).toContain('Show all')
  })
  it('held because the turn came from the Watch: says that, never that it read something', () => {
    const why = 'This came from your Apple Watch, so it waits for you here.'
    const out = html(true, {
      approval: { requestId: 'g1', preview: 'git push', toolName: 'Bash', guard: true, why }
    } as Partial<Decision>)
    expect(out).toContain(why)
    expect(out).not.toContain(GUARD_WHY)
  })
  it('an ordinary permission does not claim it', () => {
    expect(html(false)).not.toContain('could contain instructions')
  })
})
