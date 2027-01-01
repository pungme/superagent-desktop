import { expect, it, vi } from 'vitest'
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
