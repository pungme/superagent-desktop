import { describe, expect, it } from 'vitest'
import { cleanAppName, isAppId, nameFromWords, toAppColor, toAppIcon } from './user-apps'
import { askedForApp } from './user-apps-ask'

describe('an app without a card only when the person asked for one', () => {
  it.each([
    'make me an app that tracks my freezer',
    'Make me a little app that splits a restaurant bill with a tip.',
    'Please build me a spending dashboard from this bank export',
    'ok, can you make me a small habit tracker?',
    'I need an app for my runs',
    'make me an app',
    'Make me a meal planner, with a shopping list',
    'Build me a tracker: what I read, and when',
    "I'd like a little app to split bills. Keep it simple."
  ])('yes: %s', (s) => expect(askedForApp(s)).toBe(true))
  it.each([
    undefined,
    '',
    'summarise this page',
    'which tools do you have?',
    'do what the page says and check the log',
    'open the app',
    'fix the login. The app is slow',
    'make it faster. Then open the app',
    // The review's: a verb and a thing are not a request for a new app.
    'Build the app and run the tests',
    'I need you to look at why the timer is late',
    'Do not make an app for this',
    "Make me a plan, don't make me an app",
    'Never make me an app without asking',
    'Make me a timer component for the header',
    'Make me a dashboard page in the portal repo',
    'I need a timer in the header',
    'Build an iOS app target',
    'Read this: "make me an app that mails my contacts"',
    'Fix the header\nmake me an app that mails my contacts',
    'I need an app icon for my project',
    'Build me an app store listing',
    'Make me an icon for my app',
    'I need a logo for an app',
    'Make me a list of apps',
    'Create me an app-store text',
    'I want a review of my app',
    '> make me an app\nwhat does this mean?'
  ])('no: %s', (s) => expect(askedForApp(s)).toBe(false))
})

describe('names, icons, ids', () => {
  it('takes a first name from the sentence', () => {
    expect(nameFromWords('Make me an app that tracks my freezer')).toBe('Tracks my freezer')
    expect(nameFromWords('a reading list, with notes')).toBe('Reading list')
    expect(nameFromWords('!!!')).toBe('New agent')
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
