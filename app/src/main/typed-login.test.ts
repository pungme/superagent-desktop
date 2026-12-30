import { EventEmitter } from 'events'
import { describe, expect, it, vi } from 'vitest'
import type { WebContents } from 'electron'
import { loadAddress } from './typed-login'

class Page extends EventEmitter {
  loaded: string[] = []
  loadURL = async (url: string): Promise<void> => void this.loaded.push(url)
  asks(url: string, isProxy = false): unknown[] | null {
    const answer = vi.fn()
    const preventDefault = vi.fn()
    this.emit('login', { preventDefault }, { url }, { isProxy }, answer)
    expect(preventDefault.mock.calls.length).toBe(answer.mock.calls.length)
    return answer.mock.calls[0] ?? null
  }
}
const open = (url: string): Page => {
  const p = new Page()
  void loadAddress(p as unknown as WebContents, url)
  return p
}
const TYPED = 'http://made-up:p%40ss@site.test/a'

describe('an address typed with a name and password', () => {
  it('is loaded without them, and they answer that site once', () => {
    const p = open(TYPED)
    expect(p.loaded).toEqual(['http://site.test/a'])
    expect(p.asks('http://site.test/a')).toEqual(['made-up', 'p@ss'])
    // Wrong: not sent again and again.
    expect(p.asks('http://site.test/a')).toBeNull()
  })
  it('never answers another site or a proxy', () => {
    const p = open(TYPED)
    expect(p.asks('http://other.test/')).toBeNull()
    expect(p.asks('https://site.test/')).toBeNull()
    expect(p.asks('http://site.test/a', true)).toBeNull()
    expect(p.asks('http://site.test/a')).not.toBeNull()
  })
  it('forgets them when the page opened without asking, failed, or another address was typed', () => {
    const opened = open(TYPED)
    opened.emit('did-navigate')
    expect(opened.asks('http://site.test/later')).toBeNull()
    const failed = open(TYPED)
    failed.emit('did-fail-load', {}, -3, '', '', true)
    failed.emit('did-fail-load', {}, -105, '', '', true)
    expect(failed.asks('http://site.test/a')).toBeNull()
    const again = open(TYPED)
    void loadAddress(again as unknown as WebContents, 'http://site.test/b')
    expect(again.asks('http://site.test/b')).toBeNull()
  })
})
