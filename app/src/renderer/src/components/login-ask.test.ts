import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { LoginAsk } from './GuardAsks'

const draw = (noAlways?: string): string =>
  renderToStaticMarkup(
    createElement(LoginAsk, {
      ask: { requestId: 'r', workspaceId: 'w', sessionId: 'c', toolName: 'sign_in', kind: 'login', preview: 'Sign in to a.example', noAlways },
      agentName: 'Claude',
      onAnswer: vi.fn()
    })
  )

it('an ordinary chat’s saved login can be allowed once or for the project', () => {
  const html = draw()
  expect(html).toContain('data-testid="login-once"')
  expect(html).toContain('data-testid="login-always"')
  expect(html).not.toContain('login-no-always')
})
it('an incognito chat’s only once, and the card says why', () => {
  const html = draw('It would keep this site after the chat.')
  expect(html).toContain('data-testid="login-once"')
  expect(html).not.toContain('data-testid="login-always"')
  expect(html).toContain('It would keep this site after the chat.')
})
