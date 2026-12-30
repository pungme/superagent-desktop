import { it, expect } from 'vitest'
import {
  holdAuth,
  releaseAuth,
  authHeld,
  anyAuthHeld,
  authAware,
  rememberHttpSecret,
  scrubHttpSecrets,
  HTTP_AUTH_WAIT,
  repeatsHttpSecret
} from './http-auth-guard'
it('holds every tab of the chat until every challenge has finished', () => {
  const a = {},
    b = {}
  holdAuth('w::c', a)
  holdAuth('w::c::t2', b)
  expect(authHeld('w::c::t3')).toBe(true)
  expect(authHeld('w::other')).toBe(false)
  releaseAuth('w::c', a)
  expect(anyAuthHeld()).toBe(true)
  releaseAuth('w::c', b)
  expect(anyAuthHeld()).toBe(false)
})
it('interrupts a pending navigation without waiting for a password', async () => {
  const a = {},
    p = authAware('w::c', new Promise<void>(() => {}))
  holdAuth('w::c', a)
  await expect(p).rejects.toThrow(HTTP_AUTH_WAIT)
  releaseAuth('w::c', a)
})
it('redacts session-only credentials and the Basic header value', () => {
  rememberHttpSecret('local-user', 'local-test-password')
  for (const value of [
    'local-test-password',
    Buffer.from('local-user:local-test-password').toString('base64')
  ])
    expect(scrubHttpSecrets(value)).not.toContain(value)
})

it('does not interrupt navigation merely to inspect the arriving response', async () => {
  const token = {}
  holdAuth('w::c', token, false)
  await expect(authAware('w::c', Promise.resolve('loaded'))).resolves.toBe('loaded')
  releaseAuth('w::c', token)
})
it('holds even a short or ordinary-word password reflected by the server', () => {
  expect(repeatsHttpSecret({ text: 'password', fields: [] }, ['password'])).toBe(true)
  expect(repeatsHttpSecret({ text: 'abc', fields: [] }, ['a'])).toBe(true)
  expect(repeatsHttpSecret({ text: 'Welcome', fields: [] }, ['local-test-password'])).toBe(false)
})
