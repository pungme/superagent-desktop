import { describe, it, expect } from 'vitest'
import { httpPrompt } from './http-auth'
const auth = {
  isProxy: false,
  host: 'localhost',
  port: 8080,
  scheme: 'basic',
  realm: '<script>Untrusted</script>'
}
describe('HTTP authentication attribution', () => {
  it('names the exact requesting origin and port, never the realm', () => {
    const p = httpPrompt('http://localhost:8080/private', 'http://localhost:8080/', auth)!
    expect(p.origin).toBe('http://localhost:8080')
    expect(p.insecure).toBe(true)
    expect(JSON.stringify({ origin: p.origin })).not.toContain('script')
  })
  it('refuses cross-origin frames, ports and protocols', () => {
    for (const url of [
      'http://evil.test',
      'http://localhost:8081/',
      'https://localhost:8080/',
      'data:text/html,test'
    ])
      expect(httpPrompt(url, 'http://localhost:8080/', auth)).toBeNull()
  })
  it('separates proxy and server challenges and warns independently of page TLS', () => {
    const p = httpPrompt('https://localhost/', 'https://localhost/', { ...auth, isProxy: true })!
    expect(p.origin).toBe('localhost:8080')
    expect(p.proxy).toBe(true)
    expect(p.insecure).toBe(true)
    expect(p.key).not.toBe(httpPrompt('https://localhost/', 'https://localhost/', auth)!.key)
  })
  it('does not warn on an HTTPS server challenge', () =>
    expect(httpPrompt('https://localhost/', 'https://localhost/', auth)?.insecure).toBe(false))
  it('separates realms and schemes for coalescing', () => {
    const get = (a: typeof auth) => httpPrompt('http://localhost/', 'http://localhost/', a)!.key
    expect(get(auth)).not.toBe(get({ ...auth, realm: 'other' }))
    expect(get(auth)).not.toBe(get({ ...auth, scheme: 'digest' }))
  })
})
