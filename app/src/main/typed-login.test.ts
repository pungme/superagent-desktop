import { EventEmitter } from 'events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WebContents } from 'electron'
import { loadAddress } from './typed-login'

class Page extends EventEmitter {
  loaded: string[] = []
  loading = true
  loadURL = async (url: string): Promise<void> => void this.loaded.push(url)
  isDestroyed = (): boolean => false
  isLoadingMainFrame = (): boolean => this.loading
  asks(url: string, isProxy = false): unknown[] | null {
    const answer = vi.fn()
    const preventDefault = vi.fn()
    this.emit('login', { preventDefault }, { url }, { isProxy }, answer)
    expect(preventDefault.mock.calls.length).toBe(answer.mock.calls.length)
    return answer.mock.calls[0] ?? null
  }
  begins = (url = PAGE): boolean => this.emit('did-start-navigation', {}, url, false, true)
}
const PAGE = 'http://site.test/a'
const TYPED = 'http://made-up:p%40ss@site.test/a'
const open = (url: string): Page => {
  const p = new Page()
  void loadAddress(p as unknown as WebContents, url)
  return p
}
beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe('an address typed with a name and password', () => {
  it('is loaded without them, and they answer that page once', () => {
    const p = open(TYPED + '#part')
    expect(p.loaded).toEqual([PAGE + '#part'])
    p.begins(PAGE + '#part')
    expect(p.asks(PAGE)).toEqual(['made-up', 'p@ss'])
    // Wrong: not sent again and again.
    expect(p.asks(PAGE)).toBeNull()
  })
  it('never answers another site, a proxy, or a frame of the page before it', () => {
    const p = open(TYPED)
    p.begins()
    expect(p.asks('http://other.test/a')).toBeNull()
    expect(p.asks('https://site.test/a')).toBeNull()
    expect(p.asks('http://site.test/frame')).toBeNull()
    expect(p.asks(PAGE, true)).toBeNull()
    expect(p.asks(PAGE)).not.toBeNull()
  })
  it('follows the page inside its site, and is forgotten when it is sent to another', () => {
    const inside = open(TYPED)
    inside.begins()
    inside.emit('did-redirect-navigation', {}, 'http://site.test/b', false, true)
    expect(inside.asks(PAGE)).toBeNull()
    expect(inside.asks('http://site.test/b')).not.toBeNull()
    const away = open(TYPED)
    away.begins()
    away.emit('did-redirect-navigation', {}, 'http://other.test/a', false, true)
    expect(away.asks(PAGE)).toBeNull()
  })
  it.each<[string, (p: Page) => void]>([
    ['the page opened without asking', (p) => p.emit('did-navigate')],
    ['it failed', (p) => p.emit('did-fail-load', {}, -105, '', PAGE, true)],
    ['it was stopped', (p) => p.emit('did-fail-load', {}, -3, '', PAGE, true)],
    ['another page was opened', (p) => p.begins('http://site.test/other')],
    [
      'it became a download',
      (p) => {
        p.loading = false
        p.emit('did-stop-loading')
        vi.advanceTimersByTime(1000)
      }
    ]
  ])('is forgotten when %s', (_how, end) => {
    const p = open(TYPED)
    p.begins()
    end(p)
    expect(p.asks(PAGE)).toBeNull()
  })
  it('outlives the end of the page before it', () => {
    const p = open(TYPED)
    p.emit('did-fail-load', {}, -3, '', 'http://before.test/', true)
    p.emit('did-stop-loading')
    vi.advanceTimersByTime(1000)
    p.begins()
    p.loading = true
    p.emit('did-stop-loading')
    vi.advanceTimersByTime(1000)
    expect(p.asks(PAGE)).not.toBeNull()
  })
  it('goes when another address is typed', () => {
    const p = open(TYPED)
    void loadAddress(p as unknown as WebContents, PAGE)
    expect(p.asks(PAGE)).toBeNull()
  })
  it('is used however the browser spells the page', () => {
    const p = open('http://made-up:pw@site.test/a|b^c')
    p.begins('http://site.test/a%7Cb%5Ec')
    expect(p.asks('http://site.test/a%7Cb%5Ec')).not.toBeNull()
  })
})
