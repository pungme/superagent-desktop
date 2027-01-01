import { it, expect } from 'vitest'
import {
  anyAuthHeld,
  authAsking,
  authAware,
  authHeld,
  authMessage,
  closeAddress,
  closeSite,
  computerMessage,
  forgetHttpSecret,
  holdAuth,
  heldPages,
  heldWhere,
  holdEverywhere,
  HTTP_AUTH_CLOSED,
  HTTP_AUTH_WAIT,
  httpSecretCount,
  isClosedAddress,
  MAX_ADDRESSES,
  publicAddress,
  publicText,
  releaseAuth,
  releaseEverywhere,
  rememberHttpSecret,
  scrubHttpSecrets,
  showAddress
} from './http-auth-guard'
import { noteIncognito, resetIncognito } from './incognito-ids'

it('holds every tab of the chat until every page has let go', () => {
  const a = {},
    b = {}
  holdAuth('w::c', a, 'asking')
  holdAuth('w::c::t2', b, 'closed')
  expect(authHeld('w::c::t3')).toBe(true)
  expect(authHeld('w::other')).toBe(false)
  expect(authMessage('w::c')).toBe(HTTP_AUTH_WAIT)
  releaseAuth('w::c', a)
  expect(authAsking('w::c')).toBe(false)
  expect(authMessage('w::c')).toBe(HTTP_AUTH_CLOSED)
  releaseAuth('w::c', b)
  expect(anyAuthHeld()).toBe(false)
})
it('closes every chat when a signed-in answer cannot be told to a page', () => {
  const t = {}
  holdEverywhere(t)
  expect(authHeld('w::any')).toBe(true)
  releaseEverywhere(t)
  expect(authHeld('w::any')).toBe(false)
})
it('interrupts a pending navigation for a question, not for a closed page', async () => {
  const a = {},
    p = authAware('w::c', new Promise<void>(() => {}))
  holdAuth('w::c', a, 'asking')
  await expect(p).rejects.toThrow(HTTP_AUTH_WAIT)
  holdAuth('w::c', a, 'closed')
  await expect(authAware('w::c', Promise.resolve('loaded'))).resolves.toBe('loaded')
  releaseAuth('w::c', a)
})
it('keeps a signed-in site closed to its chat only, and addresses reached from it', () => {
  closeSite('w::s', 'http://127.0.0.1:9')
  expect(isClosedAddress('w::s::t2', 'http://127.0.0.1:9/other')).toBe(true)
  expect(isClosedAddress('w::s', 'blob:http://127.0.0.1:9/x')).toBe(true)
  expect(isClosedAddress('w::s', 'ws://127.0.0.1:9/x')).toBe(true)
  expect(isClosedAddress('w::s', 'http://127.0.0.1:10/')).toBe(false)
  expect(isClosedAddress('w::z', 'http://127.0.0.1:9/')).toBe(false)
  closeAddress('w::s', 'http://else.test/?p=x', 'http://127.0.0.1:9')
  expect(isClosedAddress('w::s', 'http://else.test/?p=x')).toBe(true)
  expect(isClosedAddress('w::s', 'http://else.test/')).toBe(false)
})
it('closes everything rather than forget an address', () => {
  for (let n = 0; n <= MAX_ADDRESSES; n++) closeAddress('w::many', `http://a.test/${n}`, '')
  expect(isClosedAddress('w::many', 'http://never-seen.test/')).toBe(true)
})
it('hides a password in its own chat only, and forgets it with its sign-in', () => {
  const one = {},
    two = {}
  rememberHttpSecret('p1::c', one, 'realm-a', 'local-user', 'local-test-password')
  rememberHttpSecret('p1::c', one, 'realm-b', 'local-user', 'local-second-password')
  rememberHttpSecret('p2::c', two, 'realm-a', 'local-user', 'local-third-password')
  const basic = Buffer.from('local-user:local-test-password').toString('base64')
  for (const value of ['local-test-password', basic]) {
    expect(scrubHttpSecrets(value, 'p1::c::t2')).not.toContain(value)
    expect(scrubHttpSecrets(value, 'p2::c')).toBe(value)
  }
  // A new try takes the old one's place.
  rememberHttpSecret('p1::c', one, 'realm-a', 'local-user', 'local-fourth-password')
  expect(httpSecretCount()).toBe(3)
  expect(scrubHttpSecrets('local-test-password', 'p1::c')).toBe('local-test-password')
  forgetHttpSecret(one, 'realm-a')
  expect(httpSecretCount()).toBe(2)
  forgetHttpSecret(one)
  forgetHttpSecret(two)
  expect(httpSecretCount()).toBe(0)
})
it('says only the site signed in to, with no password remembered', () => {
  closeSite('w::p', 'http://127.0.0.1:9')
  closeAddress('w::p', 'http://local-secret.test/a', 'http://127.0.0.1:9')
  expect(httpSecretCount()).toBe(0)
  expect(publicAddress('w::p', 'http://127.0.0.1:9/x?p=local-secret#y')).toBe('http://127.0.0.1:9/')
  expect(publicAddress('w::p::t2', 'http://LOCAL-secret.test/a')).toBe('http://127.0.0.1:9/')
  expect(publicAddress('w::p', 'http://else.test/b?q=1')).toBe('http://else.test/b?q=1')
  expect(publicAddress('w::p', 'http://else.test/b?q=1', 'http://127.0.0.1:9')).toBe('http://127.0.0.1:9/')
  // Behind a proxy there is no site to name.
  expect(publicAddress('w::p', 'http://else.test/b?q=1', '')).toBe('')
  // A log line cuts addresses short, so there none in that chat is trusted.
  expect(publicText('w::p', '-105 failed http://u:local-secret@else.test/a?p=local-sec http://127.0.0.1:9/a end')).toBe(
    '-105 failed http://… http://127.0.0.1:9/ end'
  )
  expect(publicText('w::q', 'http://else.test/a?b')).toBe('http://else.test/a?b')
})
it('names the held pages by site and chat, never by address', () => {
  const t = {}
  holdAuth('w::n::t2', t, 'closed', 'http://else.test')
  expect(heldPages()).toEqual([{ base: 'w::n', site: 'http://else.test' }])
  expect(computerMessage(['http://else.test in the chat “Fix login”'])).toContain('“Fix login”')
  releaseAuth('w::n::t2', t)
  expect(heldPages()).toEqual([])
})
it('never closes an address agents could read before the sign-in', () => {
  showAddress('w::o', 'http://start.test/a')
  closeSite('w::o', 'http://127.0.0.1:9')
  closeAddress('w::o::t2', 'http://START.test/a', 'http://127.0.0.1:9')
  closeAddress('w::o', 'http://start.test/b', 'http://127.0.0.1:9')
  expect(isClosedAddress('w::o', 'http://start.test/a')).toBe(false)
  expect(isClosedAddress('w::o', 'http://start.test/b')).toBe(true)
})

it('names a held page for every chat, but of an incognito one neither its name nor the site', () => {
  const page = (chat: string): { base: string; site: string } => ({ base: `w::${chat}`, site: 'pond.test' })
  noteIncognito('secret')
  expect(heldWhere(page('open'), 'Garden', 'shop')).toBe('pond.test in the chat “Garden” (project shop)')
  expect(heldWhere(page('secret'), 'Surprise party', 'shop')).toBe('a page in an incognito chat (project shop)')
  resetIncognito()
})
