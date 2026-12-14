import { describe, expect, it } from 'vitest'
import {
  clampPauseMs,
  isPauseReason,
  looksSensitive,
  PAUSE_DEFAULT_MS,
  reviewMode,
  sendShortcutReason
} from './computer-pause'
import { QUITS_REASON, riskyControl, riskyShortcut, SENDS_REASON } from './computer-use'

describe('review pause classes', () => {
  it('Send / Post / Submit buttons and quits get the countdown', () => {
    for (const l of ['Send', 'Send Now', 'Post', 'Reply', 'Submit', 'Publish', 'Senden'])
      expect(riskyControl('AXButton', l), l).toBe(SENDS_REASON)
    expect(riskyControl('AXMenuItem', 'Quit Mail')).toBe(QUITS_REASON)
    expect(isPauseReason(riskyShortcut('cmd+q'))).toBe(true)
    expect(isPauseReason(riskyControl('AXButton', 'Send'))).toBe(true)
  })
  it('permanent delete, Empty Trash, payments, credentials and logout stay a blocking ask', () => {
    for (const [role, l] of [
      ['AXMenuItem', 'Empty Trash…'],
      ['AXMenuItem', 'Delete Immediately'],
      ['AXButton', 'Delete'],
      ['AXButton', 'Buy Now'],
      ['AXButton', 'Pay'],
      ['AXButton', 'Send Money'],
      ['AXButton', 'Bezahlen'],
      ['AXButton', 'Autofill'],
      ['AXMenuItem', 'Log Out Sam…'],
      ['AXMenuItem', 'Restart…'],
      ['AXMenuItem', 'Force Quit Safari']
    ]) {
      const r = riskyControl(role, l)
      expect(r, l).not.toBeNull()
      expect(isPauseReason(r), l).toBe(false)
    }
    for (const k of ['cmd+shift+backspace', 'cmd+shift+q', 'cmd+ctrl+q'])
      expect(isPauseReason(riskyShortcut(k)), k).toBe(false)
  })
  it('⌘↩ sends in mail and chat apps only', () => {
    expect(sendShortcutReason('cmd+return', 'com.apple.mail')).toBe(SENDS_REASON)
    expect(sendShortcutReason('Command+Enter', 'com.tinyspeck.slackmacgap')).toBe(SENDS_REASON)
    expect(sendShortcutReason('cmd+shift+d', 'com.apple.mail')).toBe(SENDS_REASON)
    expect(sendShortcutReason('cmd+return', 'com.apple.Terminal')).toBeNull()
    expect(sendShortcutReason('cmd+shift+d', 'com.tinyspeck.slackmacgap')).toBeNull()
    expect(sendShortcutReason('meta+return', 'com.apple.mail')).toBe(SENDS_REASON)
    expect(sendShortcutReason('meta+shift+d', 'com.apple.mail')).toBe(SENDS_REASON)
    expect(sendShortcutReason('return', 'com.apple.mail')).toBeNull()
    expect(sendShortcutReason('return', 'com.apple.MobileSMS')).toBe(SENDS_REASON)
    expect(sendShortcutReason('Enter', 'com.hnc.Discord')).toBe(SENDS_REASON)
    expect(sendShortcutReason('return', 'com.apple.TextEdit')).toBeNull()
  })
  it('decides: pause only for the lower tier, with a countdown to show', () => {
    const base = { alwaysAsk: false, canShow: true }
    expect(reviewMode({ ...base, reason: SENDS_REASON })).toBe('pause')
    expect(reviewMode({ ...base, reason: null })).toBe('none')
    expect(reviewMode({ ...base, reason: 'deletes for good' })).toBe('ask')
    expect(reviewMode({ ...base, reason: SENDS_REASON, alwaysAsk: true })).toBe('ask')
    expect(reviewMode({ ...base, reason: SENDS_REASON, canShow: false })).toBe('ask')
    expect(reviewMode({ ...base, reason: SENDS_REASON, sensitive: true })).toBe('ask')
  })
  it('keeps the length sensible', () => {
    expect(clampPauseMs(undefined)).toBe(PAUSE_DEFAULT_MS)
    expect(clampPauseMs(10)).toBe(1000)
    expect(clampPauseMs(99999)).toBe(15000)
    expect(clampPauseMs(6000)).toBe(6000)
  })
  it('credentials wording is sensitive', () => {
    expect(looksSensitive('Click "Sign in": it sends a form')).toBe(true)
    expect(looksSensitive('Click "Send": it sends a message')).toBe(false)
  })
})
