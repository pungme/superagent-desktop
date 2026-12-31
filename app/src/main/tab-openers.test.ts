import { expect, it } from 'vitest'
import { createKeyboardOwner } from './pane-key-guard'
import { OPENED_MS, createTabOpeners } from './tab-openers'

it('a key held down makes no new presses out of the tabs it opens', () => {
  let t = 1000
  const keys = createKeyboardOwner(() => t)
  const tabs = createTabOpeners(() => t)
  keys.mouseDown('p::c')
  keys.key('p::c', 'a')
  tabs.opened('p::c::t1', 'p::c', keys.gesture('p::c'))
  expect(tabs.gestureOf('p::c::t1')).toBe(1000)
  // Held for five seconds: the page still counts as in use, but there is no press behind it.
  for (let i = 0; i < 100; i++) {
    t += 50
    keys.key('p::c', 'a', true)
  }
  expect(keys.actedIn('p::c')).toBe(true)
  tabs.opened('p::c::t2', 'p::c', keys.gesture('p::c'))
  expect(tabs.gestureOf('p::c::t2')).toBeNull()
  // Not a tab opened from a page, or no longer: something else has to say.
  expect(tabs.gestureOf('p::c')).toBeUndefined()
  t += OPENED_MS
  expect(tabs.gestureOf('p::c::t2')).toBeUndefined()
  tabs.forget('p::c::t2')
  expect(tabs.of('p::c::t2')).toBeUndefined()
})
