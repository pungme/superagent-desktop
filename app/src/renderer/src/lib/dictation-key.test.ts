import { describe, expect, it } from 'vitest'
import { isDictationKey, NBSP, withoutStraySpace } from './dictation-key'

const key = (o: Partial<KeyboardEvent>): KeyboardEvent =>
  ({ altKey: false, ctrlKey: false, metaKey: false, code: '', ...o }) as KeyboardEvent

describe('isDictationKey', () => {
  it('is ⌥Space alone', () => {
    expect(isDictationKey(key({ altKey: true, code: 'Space' }))).toBe(true)
    expect(isDictationKey(key({ code: 'Space' }))).toBe(false)
    expect(isDictationKey(key({ altKey: true, code: 'KeyV' }))).toBe(false)
  })
  it('leaves ⌃⌥Space and ⌥⌘Space to their owners', () => {
    expect(isDictationKey(key({ altKey: true, ctrlKey: true, code: 'Space' }))).toBe(false)
    expect(isDictationKey(key({ altKey: true, metaKey: true, code: 'Space' }))).toBe(false)
  })
})

describe('withoutStraySpace', () => {
  it('takes back a no-break space the key put at the caret', () => {
    expect(withoutStraySpace('hello', 5, `hello${NBSP}`)).toBe('hello')
    expect(withoutStraySpace('helo', 2, `he${NBSP}lo`)).toBe('helo')
  })
  it('takes back a plain space too', () => {
    expect(withoutStraySpace('hello', 5, 'hello ')).toBe('hello')
  })
  it('leaves the text alone when nothing got in, or something else changed', () => {
    expect(withoutStraySpace('hello', 5, 'hello')).toBeNull()
    expect(withoutStraySpace('hello', 5, 'hello world')).toBeNull()
    expect(withoutStraySpace('hello', 0, `hello${NBSP}`)).toBeNull()
  })
})
