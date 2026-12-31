import { describe, it, expect } from 'vitest'
import { httpPrompt, PROMPT_LIMITS, PromptBudget, promptBox, promptMinHeight } from './http-auth'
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

describe('how often a page may ask', () => {
  it('stops a site, then the pane, until time passes or the person goes somewhere', () => {
    const b = new PromptBudget()
    for (let n = 0; n < PROMPT_LIMITS.perSite; n++) expect(b.ask('a', n)).toBe(true)
    expect(b.ask('a', 10)).toBe(false)
    for (let n = PROMPT_LIMITS.perSite; n < PROMPT_LIMITS.perPane; n++)
      expect(b.ask(`other-${n}`, 10)).toBe(true)
    expect(b.ask('new', 10)).toBe(false)
    expect(b.ask('new', PROMPT_LIMITS.windowMs + 10)).toBe(true)
    b.personRetry()
    expect(b.ask('a', 11)).toBe(true)
  })
  it('pauses a cancelled site, and only that one', () => {
    const b = new PromptBudget()
    b.cancelled('a', 0)
    expect(b.ask('a', PROMPT_LIMITS.pauseMs - 1)).toBe(false)
    expect(b.ask('b', 1)).toBe(true)
    expect(b.ask('a', PROMPT_LIMITS.pauseMs)).toBe(true)
    b.cancelled('a', 0)
    b.personRetry()
    expect(b.ask('a', 1)).toBe(true)
  })
})

it('puts the prompt over its page, taller than a small preview but never wider or off the window', () => {
  const page = { x: 50, y: 80, width: 400, height: 550 }
  expect(promptBox(page, 800)).toEqual(page)
  const low = { x: 50, y: 400, width: 216, height: 86 }
  expect(promptBox(low, 800)).toEqual({ x: 50, y: 218, width: 216, height: 450 })
  expect(promptBox({ ...low, y: 750 }, 800).y).toBe(800 - promptMinHeight(216))
  expect(promptBox({ ...low, y: 10 }, 800).y).toBe(0)
  expect(promptBox({ ...low, width: 520 }, 800).height).toBe(320)
  expect(promptBox(low, 200)).toMatchObject({ y: 0, height: 200 })
  // Pop-ups as small as a page may ask for: the bar on top stays free.
  for (const [width, height] of [[320, 400], [390, 430], [395, 450], [520, 400], [900, 900]]) {
    const box = promptBox({ x: 0, y: 38, width, height }, height + 38, 38)
    expect(box.y).toBeGreaterThanOrEqual(38)
    expect(box.y + box.height).toBeLessThanOrEqual(height + 38)
  }
})
