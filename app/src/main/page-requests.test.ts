import { afterEach, expect, it, vi } from 'vitest'
import type { Session } from 'electron'
import { onPageRequest } from './page-requests'

type Listener = ((d: unknown, answer: (r: unknown) => void) => void) | null
/** Like Electron: one listener, and the next one takes its place. */
const browser = (): { ses: Session; ask: (url: string) => unknown; listening: () => boolean } => {
  let on: Listener = null
  return {
    ses: { webRequest: { onBeforeRequest: (f: Listener) => void (on = f) } } as unknown as Session,
    listening: () => !!on,
    ask: (url) => {
      let said: unknown = 'nobody asked'
      on?.({ url }, (r) => (said = r))
      return said
    }
  }
}
afterEach(() => void vi.restoreAllMocks())
const stops = (d: { url: string }): boolean => d.url.includes('post')

it('neither switches the other off, whichever came first and whichever goes first', () => {
  for (const holdFirst of [true, false])
    for (const holdLeavesFirst of [true, false]) {
      const b = browser()
      const seen = vi.fn()
      const on = { hold: () => onPageRequest(b.ses, stops, true), watch: () => onPageRequest(b.ses, seen) }
      const off = {} as Record<'hold' | 'watch', () => void>
      for (const k of holdFirst ? (['hold', 'watch'] as const) : (['watch', 'hold'] as const)) off[k] = on[k]()
      expect(b.ask('a')).toEqual({})
      expect(seen).toHaveBeenCalledTimes(1)
      expect(b.ask('post')).toEqual({ cancel: true })
      expect(seen, 'what never left is not told').toHaveBeenCalledTimes(1)
      off[holdLeavesFirst ? 'hold' : 'watch']()
      expect(b.listening()).toBe(true)
      expect(b.ask('post')).toEqual(holdLeavesFirst ? {} : { cancel: true })
      expect(seen).toHaveBeenCalledTimes(holdLeavesFirst ? 2 : 1)
      off.hold()
      off.watch()
      expect(b.listening()).toBe(false)
    }
})
it('taken away twice takes nobody else away, and browsers do not share', () => {
  const a = browser()
  const b = browser()
  const off = onPageRequest(a.ses, stops)
  off()
  onPageRequest(a.ses, stops)
  off()
  expect(a.ask('post')).toEqual({ cancel: true })
  expect(b.ask('post')).toBe('nobody asked')
})
it('a rule that fails ends in one cancel, whoever it is, and no address is written down (#881)', () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  for (const first of [true, false]) {
    let on!: (d: unknown, answer: (r: unknown) => void) => void
    const ses = { webRequest: { onBeforeRequest: (f: typeof on) => void (on = f) } } as unknown as Session
    const seen = vi.fn()
    let bad = true
    onPageRequest(ses, seen)
    onPageRequest(ses, (d) => {
      if (bad) throw new Error(`no good: ${d.url}`)
    }, first)
    const answer = vi.fn()
    on({ url: 'https://bank.example/token=quokka' }, answer)
    expect(answer.mock.calls).toEqual([[{ cancel: true }]])
    bad = false
    on({ url: 'https://bank.example/' }, answer)
    expect(answer.mock.calls[1]).toEqual([{}])
    expect(seen, 'the other one goes on').toHaveBeenCalledWith({ url: 'https://bank.example/' })
  }
  expect(JSON.stringify(log.mock.calls)).not.toMatch(/quokka|bank/)
})
it('a browser that takes no listener keeps nothing, so the next one is heard', () => {
  let fails = true
  let on: Listener = null
  const ses = { webRequest: { onBeforeRequest: (f: Listener) => { if (fails) throw new Error('gone'); on = f } } } as unknown as Session
  expect(() => onPageRequest(ses, stops)).toThrow('gone')
  fails = false
  onPageRequest(ses, stops)
  const answer = vi.fn()
  on!({ url: 'post' }, answer)
  expect(answer.mock.calls).toEqual([[{ cancel: true }]])
})
it('a rule may take itself away while it is asked, or fail to let the browser go: the others stay', () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const b = browser()
  const off = onPageRequest(b.ses, () => off(), true)
  const last = onPageRequest(b.ses, stops)
  expect(b.ask('post')).toEqual({ cancel: true })
  expect(b.ask('post')).toEqual({ cancel: true })
  b.ses.webRequest.onBeforeRequest = () => { throw new Error('destroyed') }
  expect(last).not.toThrow()
  expect(log).toHaveBeenCalledTimes(1)
})
