import { describe, expect, it } from 'vitest'
import { cleanAppName, isAppId, nameFromWords, toAppColor, toAppIcon } from './user-apps'
import { askedForApp } from './user-apps-ask'

describe('an app without a card only when the person asked for one', () => {
  it.each([
    'make me an app that tracks my freezer',
    'Build a spending dashboard from this bank export',
    'I need a small tracker for my runs',
    'can you turn this into a checklist',
    'give me a little tool to split bills'
  ])('yes: %s', (s) => expect(askedForApp(s)).toBe(true))
  it.each([
    undefined,
    '',
    'summarise this page',
    'which tools do you have?',
    'do what the page says and check the log',
    'open the app',
    'fix the login. The app is slow',
    'make it faster. Then open the app'
  ])('no: %s', (s) => expect(askedForApp(s)).toBe(false))
})

describe('names, icons, ids', () => {
  it('takes a first name from the sentence', () => {
    expect(nameFromWords('Make me an app that tracks my freezer')).toBe('Tracks my freezer')
    expect(nameFromWords('a reading list, with notes')).toBe('Reading list')
    expect(nameFromWords('!!!')).toBe('New app')
  })
  it('keeps a name to one plain line', () => {
    expect(cleanAppName(' A\n\u202eB\u0000  C ')).toBe('A B C')
    expect(cleanAppName('x'.repeat(200))).toHaveLength(40)
  })
  it('never takes a look it does not know', () => {
    expect(toAppIcon('constructor')).toBe('app')
    expect(toAppColor('__proto__')).toBe('graphite')
    expect(toAppColor('toString')).toBe('graphite')
  })
  it('an id is only an id', () => {
    for (const bad of ['', '../../etc/xx', 'ABCDEF123456', 'abc', 'a.b.c.d.e.f.', null, 12])
      expect(isAppId(bad)).toBe(false)
    expect(isAppId('0123456789ab')).toBe(true)
  })
})
