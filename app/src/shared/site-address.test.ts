import { expect, it } from 'vitest'
import { connectionOf, popupAddress } from './site-address'

it('this Mac is told by the host name, not by how the address begins', () => {
  for (const u of ['http://localhost/', 'http://LOCALHOST:3000/a', 'http://localhost./', 'http://app.localhost/',
    'http://127.0.0.1:8080/', 'http://127.1/', 'http://127.8.8.8/', 'http://0x7f000001/', 'http://0.0.0.0:3000/', 'http://[::1]:5173/'])
    expect([u, connectionOf(u)]).toEqual([u, 'local'])
  for (const u of ['http://localhost.example.com/', 'http://localhosted.example/', 'http://127.example.com/',
    'http://127.0.0.1.example.com/', 'http://0.0.0.0.example.com/', 'http://localhost@example.com/',
    'http://127.0.0.1:80@example.com/', 'http://example.com/#http://localhost/', 'http://notlocalhost/', 'http://128.0.0.1/'])
    expect([u, connectionOf(u)]).toEqual([u, 'open'])
  expect(connectionOf('https://localhost.example.com/')).toBe('secure')
  for (const u of ['', 'about:blank', 'file:///a', 'data:text/html,http://localhost', 'nonsense']) expect(connectionOf(u)).toBeNull()
})

it("a pop-up's bar says the real site, never the secrets behind the question mark", () => {
  expect(popupAddress('https://accounts.example.com/o/auth?token=abc#frag', 'shop.example')).toEqual({
    site: 'accounts.example.com', path: '/o/auth', connection: 'secure'
  })
  expect(popupAddress('https://accounts.example.com@evil.example/', '').site).toBe('evil.example')
  // A look-alike letter shows as what it is.
  expect(popupAddress('https://ex\u0430mple.com/', '').site).toMatch(/^xn--/)
  expect(popupAddress('http://127.0.0.1:81/', '')).toEqual({ site: '127.0.0.1:81', path: '', connection: 'local' })
  expect(popupAddress('blob:https://shop.example/1-2', '').site).toBe('shop.example')
  expect(popupAddress('about:blank', 'shop.example').site).toBe('Blank page from shop.example')
  expect(popupAddress('', '').site).toBe('Blank page')
  expect(popupAddress('data:text/html,https://bank.example', 'x')).toEqual({ site: 'Not a website', path: '', connection: null })
})
